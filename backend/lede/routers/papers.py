from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import uuid
from pathlib import Path
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse

from .. import __version__
from ..config import safe_resolve
from ..db import delete_paper_fts, sync_paper_fts, utc_now
from ..models import ArxivImportRequest, PaperUpdateRequest
from ..services.exporter import export_paper_markdown
from ..services.metadata_enricher import metadata_from_document
from ..services.sample_loader import load_sample_paper
from ..services.venues import derive_venue_short
from ..state import AppServices, get_services

router = APIRouter(prefix="/papers", tags=["papers"])

ALLOWED_ASSET_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".svg"}
PDF_MAGIC = b"%PDF-"
_ARXIV_NEW_RE = re.compile(r"(?:^|/|arxiv:|abs/|pdf/)(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?(?:\?.*|#.*)?$", re.IGNORECASE)
_ARXIV_OLD_RE = re.compile(r"(?:^|/|arxiv:|abs/|pdf/)([a-z-]+(?:\.[a-z-]+)?/\d{7}(?:v\d+)?)(?:\.pdf)?(?:\?.*|#.*)?$", re.IGNORECASE)


def parse_arxiv_id(raw: str) -> str | None:
    text = (raw or "").strip()
    if not text:
        return None
    for rx in (_ARXIV_NEW_RE, _ARXIV_OLD_RE):
        m = rx.search(text)
        if m:
            return m.group(1)
    return None


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _find_duplicate_paper(conn, services: AppServices, digest: str, arxiv_id: str = ""):
    if digest:
        existing = conn.execute("SELECT * FROM papers WHERE pdf_sha256 = ? LIMIT 1", (digest,)).fetchone()
        if existing is not None:
            return existing
        # Lazily backfill pdf_sha256 for papers imported before v0.3.0.
        unhashed = conn.execute("SELECT id FROM papers WHERE pdf_sha256 = ''").fetchall()
        for r in unhashed:
            pid = r["id"]
            src = services.config.paper_dir(pid) / "source.pdf"
            if src.is_file():
                try:
                    calc = _sha256_file(src)
                except OSError:
                    continue
                conn.execute("UPDATE papers SET pdf_sha256 = ? WHERE id = ?", (calc, pid))
                if calc == digest:
                    return conn.execute("SELECT * FROM papers WHERE id = ?", (pid,)).fetchone()
    # An unversioned arXiv URL can point to a newer PDF tomorrow. Only
    # explicit versions are immutable enough to skip downloading and hashing.
    if arxiv_id and re.search(r"v\d+$", arxiv_id, flags=re.IGNORECASE):
        return conn.execute(
            "SELECT * FROM papers WHERE arxiv_id = ? COLLATE NOCASE LIMIT 1", (arxiv_id,)
        ).fetchone()
    return None


def _extract_note_excerpt(note_md: str, limit: int = 96) -> str:
    for raw_line in (note_md or "").splitlines():
        line = re.sub(r"^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+|```.*$)", "", raw_line).strip()
        line = re.sub(r"[*_`~]+", "", line).strip()
        line = re.sub(r"\s+", " ", line)
        if line and line not in ("---", "***", "___"):
            return f"{line[:limit].rstrip()}…" if len(line) > limit else line
    return ""


def _paper_relations(conn, ids: list[str]) -> dict[str, dict]:
    """Read the four associations per page, including empty sets, without per-row queries."""
    result = {pid: {"collections": [], "tags": [], "highlights": 0, "vocab": 0} for pid in ids}
    for i in range(0, len(ids), 400):
        batch = ids[i : i + 400]
        marks = ",".join("?" for _ in batch)
        for pid, cid in conn.execute(
            f"SELECT paper_id, collection_id FROM paper_collections WHERE paper_id IN ({marks})", batch
        ):
            result[pid]["collections"].append(cid)
        for pid, tag in conn.execute(
            f"SELECT pt.paper_id, t.name FROM paper_tags pt JOIN tags t ON t.id = pt.tag_id "
            f"WHERE pt.paper_id IN ({marks}) ORDER BY t.name COLLATE NOCASE", batch
        ):
            result[pid]["tags"].append(tag)
        for table, key in (("highlights", "highlights"), ("vocab_entries", "vocab")):
            for pid, count in conn.execute(
                f"SELECT paper_id, COUNT(*) FROM {table} WHERE paper_id IN ({marks}) GROUP BY paper_id", batch
            ):
                result[pid][key] = count
    return result


def _serialize_paper_row(conn, row, relations: dict | None = None, *, compact: bool = False) -> dict:
    pid = row["id"]
    rel = (relations if relations is not None else _paper_relations(conn, [pid]))[pid]
    col_ids, tag_names = rel["collections"], rel["tags"]
    highlight_count, vocab_count = rel["highlights"], rel["vocab"]
    authors = json.loads(row["authors_json"] or "[]")
    meta_sources = json.loads(row["meta_sources_json"] or "{}")
    note_md = row["note_md"] or ""
    has_note = bool(row["has_note"]) if compact else bool(note_md.strip())
    note_excerpt = _extract_note_excerpt(note_md) if has_note else ""
    return {
        "id": pid,
        "title": row["title"],
        "authors": authors,
        "first_author": row["first_author"],
        "second_author": row["second_author"],
        "venue": row["venue"],
        "venue_short": (
            row["venue_short"] if meta_sources.get("venue_short") == "manual"
            else row["venue_short"] or derive_venue_short(row["venue"] or "")
        ),
        "year": row["year"],
        "doi": row["doi"],
        "arxiv_id": row["arxiv_id"],
        "abstract": row["abstract"],
        "meta_sources": meta_sources,
        "one_liner": row["one_liner"],
        "reading_status": row["reading_status"],
        "starred": bool(row["starred"]),
        "star_level": row["star_level"],
        "metadata_pending": row["parse_status"] == "ready" and bool(row["online_metadata"] or row["llm_metadata"]),
        "parse_status": row["parse_status"],
        "parse_progress": row["parse_progress"],
        "parse_error_code": row["parse_error_code"],
        "parse_error": row["parse_error"],
        "page_count": row["page_count"],
        "pdf_filename": row["pdf_filename"],
        "last_block_id": row["last_block_id"],
        "scroll_ratio": row["scroll_ratio"],
        "note_md": "" if compact else note_md,
        "has_note": has_note,
        "note_excerpt": note_excerpt,
        "highlight_count": highlight_count,
        "vocab_count": vocab_count,
        "is_sample": bool(row["is_sample"]),
        "collection_ids": col_ids,
        "tags": tag_names,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _set_paper_collections(conn, paper_id: str, collection_ids: list[str]) -> None:
    conn.execute("DELETE FROM paper_collections WHERE paper_id = ?", (paper_id,))
    valid_ids = {r["id"] for r in conn.execute("SELECT id FROM collections").fetchall()}
    for cid in dict.fromkeys(collection_ids):
        if cid in valid_ids:
            conn.execute(
                "INSERT OR IGNORE INTO paper_collections(paper_id, collection_id) VALUES (?, ?)",
                (paper_id, cid),
            )


def _set_paper_tags(conn, paper_id: str, tags: list[str]) -> None:
    conn.execute("DELETE FROM paper_tags WHERE paper_id = ?", (paper_id,))
    for raw in tags:
        name = " ".join(raw.strip().lstrip("#").split())[:60]
        if not name:
            continue
        existing = conn.execute("SELECT id FROM tags WHERE name = ?", (name,)).fetchone()
        if existing is None:
            tid = f"t_{uuid.uuid4().hex[:8]}"
            conn.execute("INSERT INTO tags(id, name) VALUES (?, ?)", (tid, name))
        else:
            tid = existing["id"]
        conn.execute(
            "INSERT OR IGNORE INTO paper_tags(paper_id, tag_id) VALUES (?, ?)",
            (paper_id, tid),
        )
    # Prune orphaned tags so the sidebar stays tidy.
    conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM paper_tags)")


def _content_disposition(filename: str, fallback: str) -> str:
    safe_ascii = re.sub(r"[^A-Za-z0-9._-]+", "_", filename).strip("._") or fallback
    utf8_quoted = quote(filename, safe="")
    return f"attachment; filename=\"{safe_ascii}\"; filename*=UTF-8''{utf8_quoted}"


def _register_import(
    services: AppServices, *, paper_id: str, filename: str, digest: str, collection_id: str | None,
    force: bool, online_metadata: bool, llm_metadata: bool, arxiv_id: str = "",
) -> tuple[dict, bool]:
    """Commit one file independently so other batch entries can succeed."""
    with services.db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not force:
            existing = _find_duplicate_paper(conn, services, digest, arxiv_id)
            if existing is not None:
                return {
                    "filename": filename,
                    "reason": "sha256" if existing["pdf_sha256"] == digest else "arxiv",
                    "existing_paper": _serialize_paper_row(conn, existing),
                }, False
        title = f"arXiv:{arxiv_id}" if arxiv_id else (Path(filename).stem.replace("_", " ").strip() or "Untitled Paper")
        now = utc_now()
        conn.execute(
            """
            INSERT INTO papers(
                id, title, arxiv_id, pdf_filename, pdf_sha256, created_at, updated_at, online_metadata, llm_metadata
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (paper_id, title, arxiv_id, filename, digest, now, now, online_metadata, llm_metadata),
        )
        if collection_id:
            _set_paper_collections(conn, paper_id, [collection_id])
        sync_paper_fts(conn, paper_id)
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        return _serialize_paper_row(conn, row), True


def _copy_upload(upload: UploadFile, path: Path, limit: int) -> str:
    hasher = hashlib.sha256()
    total = 0
    with path.open("wb") as out:
        for chunk in iter(lambda: upload.file.read(1024 * 1024), b""):
            if not total and not chunk.startswith(PDF_MAGIC):
                raise ValueError("Invalid PDF header.")
            total += len(chunk)
            if total > limit:
                raise OverflowError(f"PDF exceeds the {limit // (1024 * 1024)} MB upload limit.")
            hasher.update(chunk)
            out.write(chunk)
    if not total:
        raise ValueError("Empty PDF file.")
    return hasher.hexdigest()


@router.post("/upload")
async def upload_pdfs(
    files: list[UploadFile] = File(...),
    collection_id: str | None = Form(default=None),
    force: bool = Form(default=False),
    online_metadata: bool = Form(default=False),
    llm_metadata: bool = Form(default=False),
    services: AppServices = Depends(get_services),
) -> dict:
    created_items: list[dict] = []
    duplicates: list[dict] = []
    errors: list[dict] = []

    for index, upload in enumerate(files):
        orig_name = Path(upload.filename or "untitled.pdf").name
        paper_id = f"p_{uuid.uuid4().hex[:12]}"
        paper_dir = services.config.paper_dir(paper_id)
        created = False
        owns_dir = False
        try:
            if not orig_name.lower().endswith(".pdf"):
                raise ValueError("Only PDF files are supported.")
            paper_dir.mkdir(parents=True)
            owns_dir = True
            digest = await run_in_threadpool(
                _copy_upload, upload, paper_dir / "source.pdf", services.config.max_upload_bytes
            )
            item, created = await run_in_threadpool(
                _register_import, services, paper_id=paper_id, filename=orig_name, digest=digest,
                collection_id=collection_id, force=force, online_metadata=online_metadata, llm_metadata=llm_metadata,
            )
            if created:
                created_items.append(item)
                services.job_queue.enqueue(paper_id)
            else:
                duplicates.append({**item, "index": index})
        except (ValueError, OverflowError, OSError, sqlite3.Error) as exc:
            if isinstance(exc, OverflowError):
                code = "FILE_TOO_LARGE"
            elif isinstance(exc, ValueError):
                code = "INVALID_PDF"
            else:
                code = "IMPORT_ERROR"
            errors.append({"index": index, "filename": orig_name, "message": str(exc), "code": code})
        finally:
            if owns_dir and not created:
                shutil.rmtree(paper_dir, ignore_errors=True)
            await upload.close()

    return {"items": created_items, "duplicates": duplicates, "errors": errors}


@router.post("/import-arxiv")
async def import_arxiv_papers(
    payload: ArxivImportRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    created_items: list[dict] = []
    duplicates: list[dict] = []
    errors: list[dict] = []
    max_bytes = services.config.max_upload_bytes
    seen_ids: set[str] = set()
    timeout = httpx.Timeout(connect=15.0, read=60.0, write=15.0, pool=15.0)
    async with httpx.AsyncClient(
        follow_redirects=True,
        timeout=timeout,
        headers={"User-Agent": f"Lede/{__version__} (Local Paper Reader)"},
    ) as client:
        for raw_entry in payload.items:
            arxiv_id = parse_arxiv_id(raw_entry)
            if not arxiv_id:
                errors.append({"input": raw_entry, "message": "Invalid arXiv ID or URL."})
                continue
            if arxiv_id in seen_ids:
                continue
            seen_ids.add(arxiv_id)

            if not payload.force:
                with services.db.connect() as conn:
                    dup = _find_duplicate_paper(conn, services, "", arxiv_id=arxiv_id)
                    if dup is not None:
                        duplicates.append({
                            "filename": f"arXiv:{arxiv_id}", "arxiv_id": arxiv_id, "reason": "arxiv",
                            "existing_paper": _serialize_paper_row(conn, dup),
                        })
                        continue

            pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
            paper_id = f"p_{uuid.uuid4().hex[:12]}"
            paper_dir = services.config.paper_dir(paper_id)
            orig_name = f"{arxiv_id.replace('/', '_')}.pdf"
            total = 0
            hasher = hashlib.sha256()
            created = False
            owns_dir = False
            try:
                paper_dir.mkdir(parents=True)
                owns_dir = True
                async with client.stream("GET", pdf_url) as resp:
                    if resp.status_code != 200:
                        raise ValueError(f"arXiv returned HTTP {resp.status_code}")
                    with (paper_dir / "source.pdf").open("wb") as out:
                        async for chunk in resp.aiter_bytes(chunk_size=262_144):
                            if not chunk:
                                continue
                            if not total and not chunk.startswith(PDF_MAGIC):
                                raise ValueError("arXiv did not return a valid PDF document.")
                            total += len(chunk)
                            if total > max_bytes:
                                raise ValueError(f"PDF exceeds {max_bytes // (1024 * 1024)} MB upload limit.")
                            hasher.update(chunk)
                            out.write(chunk)
                if not total:
                    raise ValueError("arXiv returned an empty document.")
                item, created = await run_in_threadpool(
                    _register_import, services, paper_id=paper_id, filename=orig_name, digest=hasher.hexdigest(),
                    collection_id=payload.collection_id, force=payload.force, arxiv_id=arxiv_id,
                    online_metadata=payload.online_metadata, llm_metadata=payload.llm_metadata,
                )
                if created:
                    created_items.append(item)
                    services.job_queue.enqueue(paper_id)
                else:
                    duplicates.append({**item, "arxiv_id": arxiv_id})
            except (ValueError, httpx.HTTPError, OSError, sqlite3.Error) as exc:
                errors.append({"input": raw_entry, "arxiv_id": arxiv_id, "message": str(exc)})
            finally:
                if owns_dir and not created:
                    shutil.rmtree(paper_dir, ignore_errors=True)

    return {"items": created_items, "duplicates": duplicates, "errors": errors}


@router.post("/load-sample")
def api_load_sample(services: AppServices = Depends(get_services)) -> dict:
    try:
        res = load_sample_paper(services.config, services.db)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (res["id"],)).fetchone()
        return {"paper": _serialize_paper_row(conn, row), "created": res["created"]}


@router.get("/{paper_id}")
def get_paper(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        return _serialize_paper_row(conn, row)


@router.get("/{paper_id}/content")
def get_paper_content(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute(
            "SELECT id, parse_status, parse_error_code, parse_error FROM papers WHERE id = ?",
            (paper_id,),
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        if row["parse_status"] != "ready" and not (services.config.paper_dir(paper_id) / "blocks.json").exists():
            raise HTTPException(
                status_code=409,
                detail={
                    "parse_status": row["parse_status"],
                    "parse_error_code": row["parse_error_code"],
                    "parse_error": row["parse_error"],
                },
            )
    blocks_file = services.config.paper_dir(paper_id) / "blocks.json"
    if not blocks_file.is_file():
        raise HTTPException(status_code=404, detail="Parsed blocks missing; try re-parsing the paper.")
    data = json.loads(blocks_file.read_text(encoding="utf-8"))
    return {
        "schema_version": data.get("schema_version", 1),
        "coord_space": data.get("coord_space", "normalized_1000"),
        "page_count": data.get("page_count", 0),
        "blocks": data.get("blocks", []),
        "toc": data.get("toc", []),
        "references": data.get("references", []),
    }


@router.get("/{paper_id}/extracted-text")
def get_extracted_text(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT id, title, body_text FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        return {"id": row["id"], "title": row["title"], "text": row["body_text"] or ""}


@router.get("/{paper_id}/pdf")
def get_paper_pdf(paper_id: str, services: AppServices = Depends(get_services)):
    try:
        pdf_path = safe_resolve(services.config.paper_dir(paper_id), "source.pdf")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid paper ID.") from exc
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="Original PDF not found.")
    return FileResponse(path=str(pdf_path), media_type="application/pdf")


@router.get("/{paper_id}/assets/{filename}")
def get_paper_asset(paper_id: str, filename: str, services: AppServices = Depends(get_services)):
    try:
        asset_path = safe_resolve(services.config.paper_dir(paper_id) / "assets", filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid asset path.") from exc
    if asset_path.suffix.lower() not in ALLOWED_ASSET_SUFFIXES or not asset_path.is_file():
        raise HTTPException(status_code=404, detail="Asset not found.")
    media_map = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
    }
    return FileResponse(
        path=str(asset_path),
        media_type=media_map.get(asset_path.suffix.lower(), "application/octet-stream"),
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.patch("/{paper_id}")
def update_paper(
    paper_id: str,
    payload: PaperUpdateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")

        updates: dict[str, object] = {}
        meta_sources = json.loads(row["meta_sources_json"] or "{}")
        fts_dirty = False

        if payload.title is not None:
            cleaned_title = " ".join(payload.title.split())
            if cleaned_title:
                updates["title"] = cleaned_title
                meta_sources["title"] = "manual"
                fts_dirty = True
        if payload.authors is not None:
            cleaned_authors = [" ".join(a.split()) for a in payload.authors if a.strip()]
            updates["authors_json"] = json.dumps(cleaned_authors, ensure_ascii=False)
            updates["first_author"] = cleaned_authors[0] if len(cleaned_authors) >= 1 else ""
            updates["second_author"] = cleaned_authors[1] if len(cleaned_authors) >= 2 else ""
            meta_sources["authors"] = "manual"
            fts_dirty = True
        if payload.venue is not None:
            new_venue = " ".join(payload.venue.split())
            updates["venue"] = new_venue
            meta_sources["venue"] = "manual"
            if (payload.venue_short is None and meta_sources.get("venue_short") != "manual"
                    and new_venue.lower() != (row["venue"] or "").lower()):
                updates["venue_short"] = derive_venue_short(new_venue)
            fts_dirty = True
        if payload.venue_short is not None:
            updates["venue_short"] = " ".join(payload.venue_short.split())
            meta_sources["venue_short"] = "manual"
            fts_dirty = True
        if payload.clear_year:
            updates["year"] = None
            meta_sources["year"] = "manual"
        elif payload.year is not None:
            updates["year"] = payload.year
            meta_sources["year"] = "manual"
        if payload.doi is not None:
            updates["doi"] = payload.doi.strip()
            meta_sources["doi"] = "manual"
        if payload.arxiv_id is not None:
            updates["arxiv_id"] = payload.arxiv_id.strip()
            meta_sources["arxiv_id"] = "manual"
        if payload.abstract is not None:
            updates["abstract"] = payload.abstract.strip()
            meta_sources["abstract"] = "manual"
        if payload.one_liner is not None:
            updates["one_liner"] = payload.one_liner.strip()
            fts_dirty = True
        if payload.star_level is not None or payload.starred is not None:
            # A legacy boolean patch must not demote an already rated paper.
            level = payload.star_level
            if level is None:
                level = max(1, row["star_level"]) if payload.starred else 0
            updates["star_level"] = level
            updates["starred"] = int(level > 0)
        if payload.note_md is not None:
            updates["note_md"] = payload.note_md
            fts_dirty = True
        if payload.last_block_id is not None or payload.scroll_ratio is not None:
            updates["last_read_at"] = utc_now()
        if payload.last_block_id is not None:
            updates["last_block_id"] = payload.last_block_id
            updates["last_read_excerpt"] = (payload.last_read_excerpt or "") if payload.last_block_id else ""
        if payload.scroll_ratio is not None:
            updates["scroll_ratio"] = float(payload.scroll_ratio)
            # Auto-promote unread -> reading once user scrolls past 10%; done is strictly manual.
            if payload.reading_status is None and row["reading_status"] == "unread" and payload.scroll_ratio >= 0.10:
                updates["reading_status"] = "reading"
        if payload.reading_status is not None:
            updates["reading_status"] = payload.reading_status

        if meta_sources != json.loads(row["meta_sources_json"] or "{}"):
            updates["meta_sources_json"] = json.dumps(meta_sources, ensure_ascii=False)
        updates["updated_at"] = utc_now()

        if updates:
            cols_sql = ", ".join(f"{k} = ?" for k in updates)
            conn.execute(f"UPDATE papers SET {cols_sql} WHERE id = ?", [*updates.values(), paper_id])
        if payload.collection_ids is not None:
            _set_paper_collections(conn, paper_id, payload.collection_ids)
        if payload.tags is not None:
            _set_paper_tags(conn, paper_id, payload.tags)
        if fts_dirty:
            sync_paper_fts(conn, paper_id)

        updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        return _serialize_paper_row(conn, updated)


@router.post("/{paper_id}/cancel")
async def cancel_parse(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        if conn.execute("SELECT 1 FROM papers WHERE id=?", (paper_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
    services.job_queue.cancel(paper_id)
    return get_paper(paper_id, services)


@router.post("/{paper_id}/retry")
async def retry_parse(
    paper_id: str,
    online_metadata: bool = False,
    llm_metadata: bool = False,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        if row["parse_status"] not in ("ready", "failed"):
            return _serialize_paper_row(conn, row)
        pdf_path = services.config.paper_dir(paper_id) / "source.pdf"
        if not pdf_path.is_file():
            raise HTTPException(status_code=404, detail="Original PDF not found.")
        conn.execute(
            """
            UPDATE papers SET parse_status='queued', parse_progress=0, parse_error_code='', parse_error='',
                online_metadata=?, llm_metadata=?, updated_at=? WHERE id=?
            """,
            (online_metadata, llm_metadata, utc_now(), paper_id),
        )
        updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        result = _serialize_paper_row(conn, updated)
    services.job_queue.enqueue(paper_id)
    return result


@router.post("/{paper_id}/refresh-metadata")
async def refresh_metadata(
    paper_id: str,
    online_metadata: bool = False,
    llm_metadata: bool = False,
    services: AppServices = Depends(get_services),
) -> dict:
    generation = services.job_queue.generation
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
    blocks_file = services.config.paper_dir(paper_id) / "blocks.json"
    parsed = json.loads(blocks_file.read_text(encoding="utf-8")) if blocks_file.is_file() else {}
    meta = await metadata_from_document(
        row, parsed, services.settings_store.load().llm, services.llm_client,
        online_metadata=online_metadata, llm_metadata=llm_metadata,
    )
    async with services.job_queue.pause_lock():
        if generation != services.job_queue.generation:
            raise HTTPException(status_code=409, detail="The library changed while refreshing metadata.")
        with services.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = conn.execute("SELECT * FROM papers WHERE id=?", (paper_id,)).fetchone()
            if current is None:
                raise HTTPException(status_code=404, detail="Paper not found.")
            meta.save(conn, current)
            sync_paper_fts(conn, paper_id)
            updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
            return _serialize_paper_row(conn, updated)


@router.get("/{paper_id}/export")
def export_paper(paper_id: str, services: AppServices = Depends(get_services)) -> Response:
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        cols = [
            r["name"]
            for r in conn.execute(
                """
                SELECT c.name FROM collections c
                JOIN paper_collections pc ON pc.collection_id = c.id
                WHERE pc.paper_id = ? ORDER BY c.name
                """,
                (paper_id,),
            ).fetchall()
        ]
        tags = [
            r["name"]
            for r in conn.execute(
                """
                SELECT t.name FROM tags t
                JOIN paper_tags pt ON pt.tag_id = t.id
                WHERE pt.paper_id = ? ORDER BY t.name
                """,
                (paper_id,),
            ).fetchall()
        ]
        highlights = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM highlights WHERE paper_id = ? ORDER BY created_at ASC", (paper_id,)
            ).fetchall()
        ]
        pinned = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM pinned_translations WHERE paper_id = ? ORDER BY created_at ASC", (paper_id,)
            ).fetchall()
        ]
        md = export_paper_markdown(dict(row), collections=cols, tags=tags, highlights=highlights, pinned=pinned)
        title_slug = re.sub(r'[\\/:*?"<>|]+', " ", row["title"]).strip()[:80] or paper_id
        return Response(
            content=md.encode("utf-8"),
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": _content_disposition(f"{title_slug}.md", "paper-notes.md")},
        )


@router.delete("/{paper_id}")
async def delete_paper(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    generation = services.job_queue.generation
    with services.db.connect() as conn:
        row = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
        delete_paper_fts(conn, paper_id)
        conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM paper_tags)")
    await services.job_queue.release_pdf(paper_id)
    if generation == services.job_queue.generation:
        paper_dir = services.config.paper_dir(paper_id)
        await run_in_threadpool(shutil.rmtree, paper_dir, ignore_errors=True)
    return {"ok": True}
