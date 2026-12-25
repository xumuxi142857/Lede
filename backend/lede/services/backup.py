from __future__ import annotations

from contextlib import closing
import json
import os
import shutil
import sqlite3
import uuid
import zipfile
from pathlib import Path

from ..config import AppConfig, safe_resolve
from ..db import Database, utc_now

MANIFEST_NAME = "lede-backup.json"
MAX_RESTORE_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB safety limit


def create_backup_zip(config: AppConfig, db: Database, dest_zip: Path) -> Path:
    """Create a consistent backup zip containing SQLite DB and papers/, excluding settings.json and models/."""
    config.ensure_dirs()
    staging = config.backups_tmp_dir / f"export-{uuid.uuid4().hex}"
    staging.mkdir(parents=True, exist_ok=True)
    snapshot_db = staging / "lede.db"
    try:
        src_conn = db.open_connection()
        dst_conn = sqlite3.connect(str(snapshot_db))
        try:
            src_conn.backup(dst_conn)
            # Never transfer sync cursors or cached remote records to another device.
            dst_conn.execute("DROP TABLE IF EXISTS github_sync")
            dst_conn.execute("DROP TABLE IF EXISTS cloud_state")
            dst_conn.commit()
            dst_conn.execute("VACUUM")
        finally:
            dst_conn.close()
            src_conn.close()

        manifest = {
            "app": "lede",
            "schema_version": 1,
            "created_at": utc_now(),
            "excludes": ["settings.json", "models/"],
        }
        manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
        assets = [p for p in sorted(config.papers_dir.rglob("*")) if p.is_file()]
        total = len(manifest_bytes) + snapshot_db.stat().st_size + sum(p.stat().st_size for p in assets)
        if total > MAX_RESTORE_UNCOMPRESSED_BYTES:
            raise ValueError("Library exceeds the 2 GiB restore limit. Use the data folder copy option.")
        with zipfile.ZipFile(dest_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            zf.writestr(MANIFEST_NAME, manifest_bytes)
            zf.write(snapshot_db, "lede.db")
            for file_path in assets:
                rel = file_path.relative_to(config.data_dir).as_posix()
                zf.write(file_path, rel)
            if sum(info.file_size for info in zf.infolist()) > MAX_RESTORE_UNCOMPRESSED_BYTES:
                raise ValueError("Library exceeds the 2 GiB restore limit. Use the data folder copy option.")
        return dest_zip
    except Exception:
        dest_zip.unlink(missing_ok=True)
        raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def restore_backup_zip(config: AppConfig, db: Database, archive_path: Path) -> dict:
    """Validate and atomically restore lede.db and papers/ while preserving settings.json and models/."""
    config.ensure_dirs()
    staging = config.backups_tmp_dir / f"restore-{uuid.uuid4().hex}"
    staging.mkdir(parents=True, exist_ok=True)
    try:
        if not zipfile.is_zipfile(archive_path):
            raise ValueError("Uploaded file is not a valid ZIP archive.")
        total_bytes = 0
        with zipfile.ZipFile(archive_path, "r") as zf:
            names = zf.namelist()
            if "lede.db" not in names:
                raise ValueError("Backup archive is missing lede.db.")
            for info in zf.infolist():
                norm = info.filename.replace("\\", "/")
                if norm.endswith("/"):
                    continue
                # Never overwrite local secrets or cached models even if tampered inside zip.
                if norm == "settings.json" or norm.startswith("models/"):
                    continue
                if norm not in (MANIFEST_NAME, "lede.db") and not norm.startswith("papers/"):
                    continue
                total_bytes += info.file_size
                if total_bytes > MAX_RESTORE_UNCOMPRESSED_BYTES:
                    raise ValueError("Backup archive exceeds maximum allowed uncompressed size.")
                target = safe_resolve(staging, norm)
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, target.open("wb") as dst:
                    shutil.copyfileobj(src, dst, length=1024 * 1024)

        staged_db = staging / "lede.db"
        if not staged_db.is_file():
            raise ValueError("Extracted backup is missing lede.db.")

        # Verify SQLite integrity & required Lede tables before mutating live data.
        check = sqlite3.connect(str(staged_db))
        try:
            integrity = check.execute("PRAGMA integrity_check").fetchone()
            if not integrity or integrity[0] != "ok":
                raise ValueError("SQLite integrity check failed on backup archive.")
            tables = {
                r[0]
                for r in check.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
            }
            required = {"papers", "collections", "highlights", "vocab_entries"}
            if not required.issubset(tables):
                raise ValueError("Backup database is missing required Lede tables.")
            paper_count = int(check.execute("SELECT COUNT(*) FROM papers").fetchone()[0])
            vocab_count = int(check.execute("SELECT COUNT(*) FROM vocab_entries").fetchone()[0])
        finally:
            check.close()

        # Migrate and validate the new database before touching the running library.
        candidate = Database(staged_db)
        try:
            candidate.init_schema()
        except sqlite3.DatabaseError as exc:
            raise ValueError("Backup has an incompatible database schema.") from exc
        with candidate.connect() as conn:
            # A backup is not permission to send the restored library to remote services.
            conn.execute("DROP TABLE IF EXISTS github_sync")
            conn.execute("DROP TABLE IF EXISTS cloud_state")
            conn.execute("UPDATE papers SET online_metadata=0, llm_metadata=0")
        (staging / "papers").mkdir(exist_ok=True)
        recover_interrupted_restore(config)
        rollback = config.backups_tmp_dir / "rollback"
        rollback.mkdir()
        try:
            if config.db_path.exists():
                with closing(sqlite3.connect(str(config.db_path))) as active:
                    if active.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]:
                        raise OSError("Database is busy. Please retry the restore.")
                os.replace(config.db_path, rollback / "lede.db")
            for suffix in ("-wal", "-shm"):
                Path(str(config.db_path) + suffix).unlink(missing_ok=True)
            os.replace(config.papers_dir, rollback / "papers")
            os.replace(staging / "papers", config.papers_dir)
            os.replace(staged_db, config.db_path)
            # Only now can we retire the old pair. Until this rename a crash rolls both back.
            os.replace(rollback, staging / "previous")
        except BaseException:
            recover_interrupted_restore(config)
            raise
        return {"ok": True, "papers": paper_count, "vocab_entries": vocab_count}
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def recover_interrupted_restore(config: AppConfig) -> None:
    """Roll back an incomplete swap. Keep recovery files intact if any move fails."""
    rollback = config.backups_tmp_dir / "rollback"
    if not rollback.is_dir():
        return
    if (rollback / "papers").exists():
        if config.papers_dir.exists():
            os.replace(config.papers_dir, rollback / f"incomplete-{uuid.uuid4().hex}")
        os.replace(rollback / "papers", config.papers_dir)
    if (rollback / "lede.db").exists():
        for suffix in ("-wal", "-shm"):
            Path(str(config.db_path) + suffix).unlink(missing_ok=True)
        os.replace(rollback / "lede.db", config.db_path)
    shutil.rmtree(rollback)
