"""A PDF plus a portable, bounded archive of its already-parsed reader content."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path

from ..db import sync_paper_fts, utc_now
from .cloudbase import LIMIT
from .sync_common import SyncError

META = ("title", "authors_json", "first_author", "second_author", "venue", "venue_short",
        "year", "doi", "arxiv_id", "abstract", "one_liner", "pdf_filename", "created_at")
ASSET = re.compile(r"p[0-9]+-(?:b|if)[0-9]+(?:-[0-9]+x[0-9]+-[a-f0-9]{16})?\.png")
MAX_READER = 64 * 1024 * 1024


def file_hash(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def local_papers(db):
    with db.connect() as conn:
        rows = conn.execute("""SELECT id, title, pdf_sha256, parse_status FROM papers
                               WHERE is_sample=0 ORDER BY created_at,id""").fetchall()
    result = {}
    for row in rows:
        if row["pdf_sha256"]:
            result.setdefault(row["pdf_sha256"], dict(row))
    return result


def backfill(cfg, db):
    with db.connect() as conn:
        rows = conn.execute("SELECT id FROM papers WHERE pdf_sha256='' AND is_sample=0 AND parse_status='ready'").fetchall()
    for row in rows:
        path = cfg.paper_dir(row["id"]) / "source.pdf"
        if path.is_file():
            digest = file_hash(path)
            with db.connect() as conn:
                conn.execute("UPDATE papers SET pdf_sha256=? WHERE id=? AND pdf_sha256=''", (digest, row["id"]))


def reader_assets(doc, pid):
    if not isinstance(doc.get("blocks"), list) or not doc["blocks"]:
        raise SyncError("integrity")
    names = set()
    for block in doc["blocks"]:
        if not isinstance(block.get("id"), str) or not isinstance(block.get("text", ""), str):
            raise SyncError("integrity")
        if block.get("asset_url"):
            name = block["asset_url"].rsplit("/", 1)[-1]
            if not ASSET.fullmatch(name):
                raise SyncError("integrity")
            block["asset_url"] = f"/api/papers/{pid}/assets/{name}"
            names.add(name)
        for match in re.finditer(r"\[\[INLINE_IMG:([^|\]]+)(?:\|[0-9]+\|[0-9]+)?\]\]", block.get("text", "")):
            if not ASSET.fullmatch(match[1]):
                raise SyncError("integrity")
            names.add(match[1])
    return names


def make_archive(cfg, db, pid, digest, target):
    folder = cfg.paper_dir(pid)
    pdf = folder / "source.pdf"
    if pdf.is_symlink() or not pdf.is_file() or file_hash(pdf) != digest:
        raise SyncError("integrity")
    with db.connect() as conn:
        row = conn.execute("SELECT " + ",".join(META) +
                           " FROM papers WHERE id=? AND pdf_sha256=? AND parse_status='ready'", (pid, digest)).fetchone()
        if not row:
            raise SyncError("busy")
    blocks = folder / "blocks.json"
    if not blocks.is_file() or blocks.is_symlink() or blocks.stat().st_size > MAX_READER:
        raise SyncError("integrity")
    doc = json.loads(blocks.read_bytes())
    names = reader_assets(doc, "shared")
    def add(z, name, content):
        # Fixed timestamps give a stable content hash when retrying interrupted uploads.
        z.writestr(zipfile.ZipInfo(name), content, compress_type=zipfile.ZIP_DEFLATED if name.endswith("json") else zipfile.ZIP_STORED)
    with zipfile.ZipFile(target, "w") as archive:
        add(archive, "paper.json", json.dumps({"schema": 1, "metadata": dict(row)}, ensure_ascii=False))
        add(archive, "blocks.json", json.dumps(doc, ensure_ascii=False))
        for name in sorted(names):
            asset = folder / "assets" / name
            if asset.is_symlink() or not asset.is_file() or asset.stat().st_size > MAX_READER:
                raise SyncError("integrity")
            add(archive, "assets/" + name, asset.read_bytes())
            if archive.fp.tell() > LIMIT:
                raise SyncError("size")
    if max(pdf.stat().st_size, target.stat().st_size) > LIMIT:
        raise SyncError("size")
    return {"digest": digest, "reader_hash": file_hash(target), "pdf_bytes": pdf.stat().st_size,
            "reader_bytes": target.stat().st_size, "title": row["title"][:1024]}


def upload_paper(cfg, db, api, pid, digest, revision):
    with tempfile.TemporaryDirectory(dir=cfg.backups_tmp_dir, prefix="cloud-") as tmp:
        archive = Path(tmp) / "reader.zip"
        manifest = make_archive(cfg, db, pid, digest, archive)
        manifest["revision"] = revision
        api.upload(manifest, False, cfg.paper_dir(pid) / "source.pdf")
        api.upload(manifest, True, archive)
        # Readers can only discover complete uploads.
        try:
            return api.add_paper(manifest)
        except SyncError as exc:
            if str(exc) != "exists":
                raise
            # A second device may have uploaded this PDF concurrently.
            winner = api.remote_papers()[digest]
            if winner["revision"] != revision:
                api.remove_files(manifest)
            return winner


def unpack(archive, target, pid):
    with zipfile.ZipFile(archive) as z:
        infos = z.infolist()
        if (len(infos) > 20002 or len(set(z.namelist())) != len(infos)
                or sum(i.file_size for i in infos) > LIMIT + MAX_READER
                or any(i.file_size > MAX_READER for i in infos)):
            raise SyncError("size")
        info = json.loads(z.read("paper.json"))
        meta = info["metadata"]
        if (info["schema"] != 1 or set(meta) != set(META)
                or any(not isinstance(meta[k], str) for k in META if k != "year")
                or (meta["year"] is not None and type(meta["year"]) is not int)
                or not isinstance(json.loads(meta["authors_json"]), list)):
            raise SyncError("integrity")
        meta["pdf_filename"] = Path(meta["pdf_filename"].replace("\\", "/")).name
        doc = json.loads(z.read("blocks.json"))
        names = reader_assets(doc, pid)
        if set(z.namelist()) != {"paper.json", "blocks.json", *("assets/" + n for n in names)}:
            raise SyncError("integrity")
        assets = target / "assets"
        assets.mkdir()
        for name in names:
            raw = z.read("assets/" + name)
            if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
                raise SyncError("integrity")
            (assets / name).write_bytes(raw)
        (target / "blocks.json").write_text(json.dumps(doc, ensure_ascii=False), "utf-8")
    return meta, doc


def download_paper(cfg, db, api, manifest):
    digest = manifest["digest"]
    pid = "p_" + uuid.uuid4().hex[:12]
    folder = cfg.paper_dir(pid)
    with tempfile.TemporaryDirectory(dir=cfg.backups_tmp_dir, prefix="cloud-") as tmp:
        stage = Path(tmp) / "data"
        stage.mkdir()
        archive = Path(tmp) / "reader.zip"
        for reader, file in ((False, stage / "source.pdf"), (True, archive)):
            with file.open("wb") as stream:
                api.download(manifest, reader, stream)
        with (stage / "source.pdf").open("rb") as source:
            if source.read(5) != b"%PDF-":
                raise SyncError("integrity")
        meta, doc = unpack(archive, stage, pid)
        # one_liner is continuously synced via the `card` record; leaving it blank on initial download
        # prevents a false local-edit conflict with incoming card events (just like note_md/star_level).
        values = ["" if k == "one_liner" else meta[k] for k in META]
        moved = False
        try:
            with db.connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                if conn.execute("SELECT id FROM papers WHERE pdf_sha256=?", (digest,)).fetchone():
                    return False
                conn.execute("INSERT INTO papers(id,pdf_sha256,parse_status,parse_progress,page_count,body_text,"
                             "updated_at," + ",".join(META) + ") VALUES(?,?,'ready',100,?,?,?," +
                             ",".join("?" for _ in META) + ")",
                             (pid, digest, int(doc.get("page_count", 0)), doc.get("plain_text", ""), utc_now(), *values))
                sync_paper_fts(conn, pid)
                stage.rename(folder)
                moved = True
        except Exception:
            if moved:
                shutil.rmtree(folder, ignore_errors=True)
            raise
    return True
