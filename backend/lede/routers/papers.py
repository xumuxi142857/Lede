from __future__ import annotations

import hashlib
import json
import re
import shutil
import uuid
from pathlib import Path
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse

from ..config import safe_resolve
from ..db import delete_paper_fts, get_descendant_collection_ids, sync_paper_fts, utc_now
from ..models import ArxivImportRequest, PaperUpdateRequest
from ..services.exporter import export_paper_markdown
from ..services.metadata_enricher import EnrichedMetadata, enrich_paper_metadata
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
    if arxiv_id:
        base_id = re.sub(r"v\d+$", "", arxiv_id, flags=re.IGNORECASE)
        existing = conn.execute(
            "SELECT * FROM papers WHERE arxiv_id = ? OR arxiv_id = ? OR arxiv_id LIKE ? LIMIT 1",
            (arxiv_id, base_id, f"{base_id}v%"),
        ).fetchone()
        if existing is not None:
            return existing
    return None


def _extract_note_excerpt(note_md: str, limit: int = 96) -> str:
    for raw_line in (note_md or "").splitlines():
        line = re.sub(r"^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+|```.*$)", "", raw_line).strip()
        line = re.sub(r"[*_`~]+", "", line).strip()
        line = re.sub(r"\s+", " ", line)
        if line and line not in ("---", "***", "___"):
            return f"{line[:limit].rstrip()}…" if len(line) > limit else line
    return ""


def _serialize_paper_row(conn, row) -> dict:
    pid = row["id"]
    col_ids = [
        r["collection_id"]
        for r in conn.execute("SELECT collection_id FROM paper_collections WHERE paper_id = ?", (pid,)).fetchall()
    ]
    tag_names = [
        r["name"]
        for r in conn.execute(
            """
            SELECT t.name FROM tags t
            JOIN paper_tags pt ON pt.tag_id = t.id
            WHERE pt.paper_id = ?
            ORDER BY t.name COLLATE NOCASE
            """,
            (pid,),
        ).fetchall()
    ]
    authors = json.loads(row["authors_json"] or "[]")
    meta_sources = json.loads(row["meta_sources_json"] or "{}")
    note_md = row["note_md"] or ""
    has_note = bool(note_md.strip())
    note_excerpt = _extract_note_excerpt(note_md) if has_note else ""
    highlight_count = int(
        conn.execute("SELECT COUNT(*) FROM highlights WHERE paper_id = ?", (pid,)).fetchone()[0]
    )
    vocab_count = int(
        conn.execute("SELECT COUNT(*) FROM vocab_entries WHERE paper_id = ?", (pid,)).fetchone()[0]
    )
    return {
        "id": pid,
        "title": row["title"],
        "authors": authors,
        "first_author": row["first_author"],
        "second_author": row["second_author"],
        "venue": row["venue"],
        "venue_short": row["venue_short"] or derive_venue_short(row["venue"] or ""),
        "year": row["year"],
        "doi": row["doi"],
        "arxiv_id": row["arxiv_id"],
        "abstract": row["abstract"],
        "meta_sources": meta_sources,
        "one_liner": row["one_liner"],
        "reading_status": row["reading_status"],
        "starred": bool(row["starred"]),
        "parse_status": row["parse_status"],
        "parse_progress": row["parse_progress"],
        "parse_error_code": row["parse_error_code"],
        "parse_error": row["parse_error"],
        "page_count": row["page_count"],
        "pdf_filename": row["pdf_filename"],
        "last_block_id": row["last_block_id"],
        "scroll_ratio": row["scroll_ratio"],
        "note_md": note_md,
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


@router.get("")
def list_papers(
    collection_id: str | None = Query(default=None),
    uncategorized: bool | None = Query(default=None),
    tag: str | None = Query(default=None),
    status: str | None = Query(default=None),
    starred: bool | None = Query(default=None),
    sort: str = Query(default="created_desc"),
    services: AppServices = Depends(get_services),
) -> dict:
    order_map = {
        "created_desc": "p.created_at DESC",
        "created_asc": "p.created_at ASC",
        "updated_desc": "p.updated_at DESC",
        "year_desc": "COALESCE(p.year, 0) DESC, p.created_at DESC",
        "year_asc": "CASE WHEN p.year IS NULL THEN 1 ELSE 0 END ASC, p.year ASC, p.created_at DESC",
        "title_asc": "p.title COLLATE NOCASE ASC",
        "venue_asc": "CASE WHEN p.venue_short = '' THEN 1 ELSE 0 END ASC, p.venue_short COLLATE NOCASE ASC, p.title COLLATE NOCASE ASC",
    }
    order_sql = order_map.get(sort, "p.created_at DESC")

    with services.db.connect() as conn:
        clauses: list[str] = []
        params: list = []
        if uncategorized is True:
            clauses.append("p.id NOT IN (SELECT DISTINCT paper_id FROM paper_collections)")
        elif collection_id:
            desc_ids = get_descendant_collection_ids(conn, collection_id)
            placeholders = ",".join("?" for _ in desc_ids)
            clauses.append(
                f"p.id IN (SELECT paper_id FROM paper_collections WHERE collection_id IN ({placeholders}))"
            )
            params.extend(desc_ids)
        if tag:
            clauses.append(
                """
                p.id IN (
                    SELECT pt.paper_id FROM paper_tags pt
                    JOIN tags t ON t.id = pt.tag_id
                    WHERE t.name = ?
                )
                """
            )
            params.append(tag.strip())
        if status in ("unread", "reading", "done"):
            clauses.append("p.reading_status = ?")
            params.append(status)
        if starred is True:
            clauses.append("p.starred = 1")

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = conn.execute(f"SELECT p.* FROM papers p {where_sql} ORDER BY {order_sql}", params).fetchall()
        items = [_serialize_paper_row(conn, r) for r in rows]

        counts_row = conn.execute(
            """
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN starred = 1 THEN 1 ELSE 0 END) AS starred,
                SUM(CASE WHEN reading_status = 'unread' THEN 1 ELSE 0 END) AS unread,
                SUM(CASE WHEN reading_status = 'reading' THEN 1 ELSE 0 END) AS reading,
                SUM(CASE WHEN reading_status = 'done' THEN 1 ELSE 0 END) AS done,
                SUM(CASE WHEN parse_status IN ('queued', 'downloading_model', 'parsing', 'extracting_meta') THEN 1 ELSE 0 END) AS active_jobs
            FROM papers
            """
        ).fetchone()
        uncat_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM papers WHERE id NOT IN (SELECT DISTINCT paper_id FROM paper_collections)"
            ).fetchone()[0]
        )
        counts = {
            "total": int(counts_row["total"] or 0),
            "uncategorized": uncat_count,
            "starred": int(counts_row["starred"] or 0),
            "unread": int(counts_row["unread"] or 0),
            "reading": int(counts_row["reading"] or 0),
            "done": int(counts_row["done"] or 0),
            "active_jobs": int(counts_row["active_jobs"] or 0),
        }
        return {"items": items, "counts": counts}


@router.post("/upload")
async def upload_pdfs(
    files: list[UploadFile] = File(...),
    collection_id: str | None = Form(default=None),
    force: bool = Form(default=False),
    services: AppServices = Depends(get_services),
) -> dict:
    if not files:
        raise HTTPException(status_code=400, detail="Please select at least one PDF file.")

    created_items: list[dict] = []
    duplicates: list[dict] = []
    max_bytes = services.config.max_upload_bytes

    for upload in files:
        orig_name = Path(upload.filename or "untitled.pdf").name
        if not orig_name.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail=f"Only PDF files are supported ({orig_name}).")

        paper_id = f"p_{uuid.uuid4().hex[:12]}"
        paper_dir = services.config.paper_dir(paper_id)
        paper_dir.mkdir(parents=True, exist_ok=True)
        pdf_path = paper_dir / "source.pdf"

        total_read = 0
        header = b""
        hasher = hashlib.sha256()
        try:
            with pdf_path.open("wb") as out:
                while True:
                    chunk = await upload.read(1024 * 1024)
                    if not chunk:
                        break
                    if len(header) < len(PDF_MAGIC):
                        header += chunk[: len(PDF_MAGIC) - len(header)]
                    total_read += len(chunk)
                    if total_read > max_bytes:
                        raise HTTPException(
                            status_code=413,
                            detail=f"{orig_name} exceeds the {max_bytes // (1024 * 1024)} MB upload limit.",
                        )
                    hasher.update(chunk)
                    out.write(chunk)
            if not header.startswith(PDF_MAGIC):
                raise HTTPException(status_code=400, detail=f"{orig_name} is not a valid PDF document.")
        except Exception:
            shutil.rmtree(paper_dir, ignore_errors=True)
            raise
        finally:
            await upload.close()

        digest = hasher.hexdigest()
        initial_title = Path(orig_name).stem.replace("_", " ").strip() or "Untitled Paper"
        now = utc_now()
        with services.db.connect() as conn:
            if not force:
                dup = _find_duplicate_paper(conn, services, digest)
                if dup is not None:
                    shutil.rmtree(paper_dir, ignore_errors=True)
                    duplicates.append(
                        {
                            "filename": orig_name,
                            "existing_paper": _serialize_paper_row(conn, dup),
                        }
                    )
                    continue
            conn.execute(
                """
                INSERT INTO papers(
                    id, title, parse_status, parse_progress, pdf_filename, pdf_sha256, created_at, updated_at
                ) VALUES (?, ?, 'queued', 0, ?, ?, ?, ?)
                """,
                (paper_id, initial_title, orig_name, digest, now, now),
            )
            if collection_id:
                _set_paper_collections(conn, paper_id, [collection_id])
            sync_paper_fts(conn, paper_id)
            row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
            created_items.append(_serialize_paper_row(conn, row))

        services.job_queue.enqueue(paper_id)

    return {"items": created_items, "duplicates": duplicates}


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
        headers={"User-Agent": "Lede/0.3.0 (Local Paper Reader)"},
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
                        duplicates.append(
                            {
                                "filename": f"arXiv:{arxiv_id}",
                                "arxiv_id": arxiv_id,
                                "existing_paper": _serialize_paper_row(conn, dup),
                            }
                        )
                        continue

            pdf_url = f"https://arxiv.org/pdf/{arxiv_id}.pdf"
            paper_id = f"p_{uuid.uuid4().hex[:12]}"
            paper_dir = services.config.paper_dir(paper_id)
            paper_dir.mkdir(parents=True, exist_ok=True)
            pdf_path = paper_dir / "source.pdf"
            orig_name = f"{arxiv_id.replace('/', '_')}.pdf"

            total_read = 0
            header = b""
            hasher = hashlib.sha256()
            try:
                async with client.stream("GET", pdf_url) as resp:
                    if resp.status_code != 200:
                        raise ValueError(f"arXiv returned HTTP {resp.status_code}")
                    with pdf_path.open("wb") as out:
                        async for chunk in resp.aiter_bytes(chunk_size=262_144):
                            if not chunk:
                                continue
                            if len(header) < len(PDF_MAGIC):
                                header += chunk[: len(PDF_MAGIC) - len(header)]
                            total_read += len(chunk)
                            if total_read > max_bytes:
                                raise ValueError(
                                    f"PDF exceeds {max_bytes // (1024 * 1024)} MB upload limit."
                                )
                            hasher.update(chunk)
                            out.write(chunk)
                if not header.startswith(PDF_MAGIC):
                    raise ValueError("arXiv did not return a valid PDF document.")
            except Exception as exc:
                shutil.rmtree(paper_dir, ignore_errors=True)
                errors.append({"input": raw_entry, "arxiv_id": arxiv_id, "message": str(exc)})
                continue

            digest = hasher.hexdigest()
            now = utc_now()
            with services.db.connect() as conn:
                if not payload.force:
                    dup = _find_duplicate_paper(conn, services, digest, arxiv_id=arxiv_id)
                    if dup is not None:
                        shutil.rmtree(paper_dir, ignore_errors=True)
                        duplicates.append(
                            {
                                "filename": orig_name,
                                "arxiv_id": arxiv_id,
                                "existing_paper": _serialize_paper_row(conn, dup),
                            }
                        )
                        continue
                conn.execute(
                    """
                    INSERT INTO papers(
                        id, title, arxiv_id, parse_status, parse_progress, pdf_filename, pdf_sha256, created_at, updated_at
                    ) VALUES (?, ?, ?, 'queued', 0, ?, ?, ?, ?)
                    """,
                    (paper_id, f"arXiv:{arxiv_id}", arxiv_id, orig_name, digest, now, now),
                )
                if payload.collection_id:
                    _set_paper_collections(conn, paper_id, [payload.collection_id])
                sync_paper_fts(conn, paper_id)
                row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
                created_items.append(_serialize_paper_row(conn, row))

            services.job_queue.enqueue(paper_id)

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
        if row["parse_status"] != "ready":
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
            if payload.venue_short is None and new_venue.lower() != (row["venue"] or "").lower():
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
        if payload.starred is not None:
            updates["starred"] = 1 if payload.starred else 0
        if payload.note_md is not None:
            updates["note_md"] = payload.note_md
            fts_dirty = True
        if payload.last_block_id is not None:
            updates["last_block_id"] = payload.last_block_id
        if payload.scroll_ratio is not None:
            updates["scroll_ratio"] = float(payload.scroll_ratio)
            # Auto-promote unread -> reading once user scrolls past 10%; done is strictly manual.
            if payload.reading_status is None and row["reading_status"] == "unread" and payload.scroll_ratio >= 0.10:
                updates["reading_status"] = "reading"
        if payload.reading_status is not None:
            updates["reading_status"] = payload.reading_status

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


@router.post("/{paper_id}/retry")
def retry_parse(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT id, parse_status FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        pdf_path = services.config.paper_dir(paper_id) / "source.pdf"
        if not pdf_path.is_file():
            raise HTTPException(status_code=404, detail="Original PDF not found.")
        conn.execute(
            """
            UPDATE papers
            SET parse_status = 'queued', parse_progress = 0, parse_error_code = '', parse_error = '', updated_at = ?
            WHERE id = ?
            """,
            (utc_now(), paper_id),
        )
        updated = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        result = _serialize_paper_row(conn, updated)
    services.job_queue.enqueue(paper_id)
    return result


@router.post("/{paper_id}/refresh-metadata")
async def refresh_metadata(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        current_title = row["title"]
        current_authors = json.loads(row["authors_json"] or "[]")
        current_venue = row["venue"]
        current_year = row["year"]
        current_doi = row["doi"]
        current_arxiv = row["arxiv_id"]
        current_abstract = row["abstract"]
        pdf_filename = row["pdf_filename"]

    blocks_file = services.config.paper_dir(paper_id) / "blocks.json"
    parsed = json.loads(blocks_file.read_text(encoding="utf-8")) if blocks_file.is_file() else {}
    existing = EnrichedMetadata(
        title=current_title,
        authors=current_authors,
        venue=current_venue,
        year=current_year,
        doi=current_doi,
        arxiv_id=current_arxiv,
        abstract=current_abstract,
        sources={"title": "file", "authors": "file", "venue": "file", "year": "file"},
    )
    settings = services.settings_store.load()
    fallback_title = Path(pdf_filename or current_title).stem.replace("_", " ").strip() or current_title
    meta = await enrich_paper_metadata(
        front_matter=parsed.get("front_matter_text", ""),
        blocks=parsed.get("blocks", []),
        pdf_meta=parsed.get("pdf_metadata", {}),
        fallback_title=fallback_title,
        llm_settings=settings.llm,
        llm_client=services.llm_client,
        existing=existing,
    )
    first_author = meta.authors[0] if len(meta.authors) >= 1 else ""
    second_author = meta.authors[1] if len(meta.authors) >= 2 else ""
    with services.db.connect() as conn:
        conn.execute(
            """
            UPDATE papers
            SET title = ?, authors_json = ?, first_author = ?, second_author = ?,
                venue = ?, venue_short = ?, year = ?, doi = ?, arxiv_id = ?,
                abstract = ?, meta_sources_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                meta.title,
                json.dumps(meta.authors, ensure_ascii=False),
                first_author,
                second_author,
                meta.venue,
                meta.venue_short,
                meta.year,
                meta.doi,
                meta.arxiv_id,
                meta.abstract,
                json.dumps(meta.sources, ensure_ascii=False),
                utc_now(),
                paper_id,
            ),
        )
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
def delete_paper(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
        delete_paper_fts(conn, paper_id)
        conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM paper_tags)")
    paper_dir = services.config.paper_dir(paper_id)
    shutil.rmtree(paper_dir, ignore_errors=True)
    return {"ok": True}
