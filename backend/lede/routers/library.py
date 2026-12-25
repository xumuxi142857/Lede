from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from ..db import get_descendant_collection_ids
from ..state import AppServices, get_services
from .papers import _paper_relations, _serialize_paper_row

router = APIRouter(prefix="/papers", tags=["library"])

_COMMON = """
    p.id, p.title, p.authors_json, p.first_author, p.second_author, p.venue, p.venue_short,
    p.year, p.doi, p.arxiv_id, p.meta_sources_json, p.one_liner, p.card_json, p.reading_status, p.starred, p.star_level,
    p.parse_status, p.parse_progress, p.parse_error_code, p.parse_error, p.page_count,
    p.pdf_filename, p.online_metadata, p.llm_metadata, p.last_block_id, p.scroll_ratio, p.is_sample, p.created_at, p.updated_at
"""
DETAIL_COLUMNS = _COMMON + ", p.abstract, p.note_md"
SUMMARY_COLUMNS = _COMMON + ", '' AS abstract, substr(p.note_md,1,512) AS note_md, p.note_md <> '' AS has_note"


ACTIVE = """parse_status IN ('queued', 'downloading_model', 'parsing', 'extracting_meta')
    OR (parse_status = 'ready' AND (online_metadata = 1 OR llm_metadata = 1))"""


@router.get("/jobs")
def list_jobs(services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        rows = conn.execute(
            "SELECT id, title, parse_status, parse_progress, parse_error_code, parse_error FROM papers "
            f"WHERE {ACTIVE} ORDER BY created_at"
        )
        items = [dict(row, metadata_pending=row["parse_status"] == "ready") for row in rows]
    return {"items": items, "active_jobs": len(items)}


@router.get("")
def list_papers(
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    collection_id: str | None = Query(default=None),
    uncategorized: bool | None = Query(default=None),
    tag: str | None = Query(default=None),
    status: str | None = Query(default=None),
    starred: bool | None = Query(default=None),
    star_level: int | None = Query(default=None, ge=1, le=3),
    venue_short: str | None = Query(default=None),
    year: int | None = Query(default=None, ge=1800, le=2100),
    role: str | None = Query(default=None),
    include_card_evidence: bool = Query(default=False),
    sort: str = Query(default="created_desc"),
    services: AppServices = Depends(get_services),
) -> dict:
    order_map = {
        "stars_desc": "p.star_level DESC, p.created_at DESC",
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
        conn.execute("BEGIN")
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
        if star_level is not None:
            clauses.append("p.star_level = ?")
            params.append(star_level)
        elif starred is True:
            clauses.append("p.starred = 1")
        if venue_short:
            clauses.append("p.venue_short = ? COLLATE NOCASE")
            params.append(venue_short.strip())
        if year is not None:
            clauses.append("p.year = ?")
            params.append(year)
        if role:
            clauses.append("COALESCE(json_extract(p.card_json, '$.role'), '') = ?")
            params.append(role.strip())

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        total = conn.execute(f"SELECT count(*) FROM papers p {where_sql}", params).fetchone()[0]
        # Older callers use the unpaginated route for full notes and abstracts.
        columns = SUMMARY_COLUMNS if limit is not None else DETAIL_COLUMNS
        rows = conn.execute(
            f"SELECT {columns} FROM papers p {where_sql} ORDER BY {order_sql}, p.id DESC LIMIT ? OFFSET ?",
            [*params, limit if limit is not None else -1, offset],
        ).fetchall()
        recent = conn.execute(
            f"SELECT {SUMMARY_COLUMNS}, p.last_read_excerpt FROM papers p WHERE last_read_at <> '' "
            "AND parse_status='ready' AND reading_status <> 'done' ORDER BY last_read_at DESC LIMIT 1"
        ).fetchone()
        ids = [r["id"] for r in rows]
        if recent and recent["id"] not in ids:
            ids.append(recent["id"])
        relations = _paper_relations(conn, ids, include_card_evidence=include_card_evidence)
        items = [
            _serialize_paper_row(
                conn,
                r,
                relations,
                compact=limit is not None,
                include_card_evidence=include_card_evidence,
            )
            for r in rows
        ]

        counts_row = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN starred = 1 THEN 1 ELSE 0 END) AS starred,
                SUM(CASE WHEN reading_status = 'unread' THEN 1 ELSE 0 END) AS unread,
                SUM(CASE WHEN reading_status = 'reading' THEN 1 ELSE 0 END) AS reading,
                SUM(CASE WHEN reading_status = 'done' THEN 1 ELSE 0 END) AS done,
                SUM(CASE WHEN {ACTIVE} THEN 1 ELSE 0 END) AS active_jobs
            FROM papers
            """
        ).fetchone()
        uncat_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM papers WHERE id NOT IN (SELECT DISTINCT paper_id FROM paper_collections)"
            ).fetchone()[0]
        )
        counts = {
            "vocab": conn.execute("SELECT count(*) FROM vocab_entries").fetchone()[0],
            "total": int(counts_row["total"] or 0),
            "uncategorized": uncat_count,
            "starred": int(counts_row["starred"] or 0),
            "unread": int(counts_row["unread"] or 0),
            "reading": int(counts_row["reading"] or 0),
            "done": int(counts_row["done"] or 0),
            "active_jobs": int(counts_row["active_jobs"] or 0),
        }
        venues_list = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT venue_short FROM papers WHERE venue_short <> '' ORDER BY venue_short COLLATE NOCASE ASC"
            ).fetchall()
        ]
        years_list = [
            int(r[0])
            for r in conn.execute(
                "SELECT DISTINCT year FROM papers WHERE year IS NOT NULL ORDER BY year DESC"
            ).fetchall()
        ]
        roles_list = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT json_extract(card_json, '$.role') AS r FROM papers "
                "WHERE COALESCE(json_extract(card_json, '$.role'), '') <> '' ORDER BY r ASC"
            ).fetchall()
        ]
        missing_meta_count = int(
            conn.execute(
                "SELECT COUNT(*) FROM papers WHERE parse_status = 'ready' AND is_sample = 0 "
                "AND (venue_short = '' OR year IS NULL OR first_author = '')"
            ).fetchone()[0]
        )
        facets = {
            "venues": venues_list,
            "years": years_list,
            "roles": roles_list,
            "missing_metadata": missing_meta_count,
        }
        return {
            "items": items, "counts": counts, "total": total, "facets": facets,
            "continue_reading": {
                **_serialize_paper_row(conn, recent, relations, compact=True),
                "last_read_excerpt": recent["last_read_excerpt"],
            } if recent else None,
        }
