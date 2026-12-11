from __future__ import annotations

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
        finally:
            dst_conn.close()
            src_conn.close()

        manifest = {
            "app": "lede",
            "schema_version": 1,
            "created_at": utc_now(),
            "excludes": ["settings.json", "models/"],
        }
        with zipfile.ZipFile(dest_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            zf.writestr(MANIFEST_NAME, json.dumps(manifest, ensure_ascii=False, indent=2))
            zf.write(snapshot_db, "lede.db")
            if config.papers_dir.is_dir():
                for file_path in sorted(config.papers_dir.rglob("*")):
                    if file_path.is_file():
                        rel = file_path.relative_to(config.data_dir).as_posix()
                        zf.write(file_path, rel)
        return dest_zip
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

        # Remove stale WAL/SHM sidecars so restored snapshot opens cleanly.
        for suffix in ("-wal", "-shm"):
            sidecar = Path(str(config.db_path) + suffix)
            if sidecar.exists():
                sidecar.unlink()
        os.replace(staged_db, config.db_path)

        staged_papers = staging / "papers"
        staged_papers.mkdir(parents=True, exist_ok=True)
        old_papers = config.backups_tmp_dir / f"old-papers-{uuid.uuid4().hex}"
        if config.papers_dir.exists():
            os.replace(config.papers_dir, old_papers)
        try:
            os.replace(staged_papers, config.papers_dir)
        except Exception:
            if old_papers.exists() and not config.papers_dir.exists():
                os.replace(old_papers, config.papers_dir)
            raise
        finally:
            shutil.rmtree(old_papers, ignore_errors=True)

        db.init_schema()
        return {"ok": True, "papers": paper_count, "vocab_entries": vocab_count}
    finally:
        shutil.rmtree(staging, ignore_errors=True)
