from __future__ import annotations

import re

from fastapi import APIRouter, Depends, Query

from ..db import parse_paper_card
from ..state import AppServices, get_services
from .papers import _serialize_paper_row

router = APIRouter(prefix="/search", tags=["search"])


def _build_fts_query(raw: str) -> str:
    tokens = re.findall(r"[\w\u4e00-\u9fff-]+", raw, flags=re.UNICODE)
    quoted = []
    for tok in tokens[:10]:
        cleaned = tok.replace('"', "")
        if not cleaned:
            continue
        quoted.append(f'"{cleaned}"*')
    return " AND ".join(quoted)


def _contains_cjk(text: str) -> bool:
    return any("\u4e00" <= ch <= "\u9fff" for ch in text)


def _extract_plain_snippet(text: str, needle: str, radius: int = 70) -> str:
    idx = text.lower().find(needle.lower())
    if idx < 0:
        return ""
    start = max(0, idx - radius)
    end = min(len(text), idx + len(needle) + radius)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(text) else ""
    snippet = text[start:end].replace("\n", " ")
    return f"{prefix}{snippet}{suffix}"


def _annotation_hit(conn, paper_id: str, term: str) -> tuple[str, str]:
    rows = conn.execute(
        "SELECT block_id, comment, quote FROM highlights WHERE paper_id = ? ORDER BY updated_at DESC",
        (paper_id,),
    )
    for row in rows:
        for field in ("comment", "quote"):
            snippet = _extract_plain_snippet(row[field], term)
            if snippet:
                return row["block_id"], snippet
    return "", ""


@router.get("")
def search_papers(
    q: str = Query(default="", max_length=200),
    services: AppServices = Depends(get_services),
) -> dict:
    term = q.strip()
    if not term:
        return {"items": []}

    with services.db.connect() as conn:
        results: list[dict] = []
        seen: set[str] = set()
        fts_query = _build_fts_query(term)
        if fts_query and not _contains_cjk(term):
            try:
                rows = conn.execute(
                    """
                    SELECT
                        paper_id,
                        snippet(papers_fts, 4, '[[H]]', '[[/H]]', '…', 18) AS snip_liner,
                        snippet(papers_fts, 5, '[[H]]', '[[/H]]', '…', 18) AS snip_note,
                        snippet(papers_fts, 6, '[[H]]', '[[/H]]', '…', 18) AS snip_ann,
                        snippet(papers_fts, 7, '[[H]]', '[[/H]]', '…', 22) AS snip_body,
                        bm25(papers_fts, 6.0, 4.0, 3.0, 5.0, 4.0, 3.0, 1.0) AS rank
                    FROM papers_fts
                    WHERE papers_fts MATCH ?
                    ORDER BY rank ASC
                    LIMIT 50
                    """,
                    (fts_query,),
                ).fetchall()
                for r in rows:
                    pid = r["paper_id"]
                    paper_row = conn.execute("SELECT * FROM papers WHERE id = ?", (pid,)).fetchone()
                    if paper_row is None:
                        continue
                    seen.add(pid)
                    snippet = ""
                    match_field = "title"
                    for field, col in (
                        ("one_liner", "snip_liner"),
                        ("note", "snip_note"),
                        ("highlight", "snip_ann"),
                        ("body", "snip_body"),
                    ):
                        val = r[col] or ""
                        if "[[H]]" in val:
                            snippet = val
                            match_field = field
                            break
                    block_id = ""
                    if match_field == "highlight":
                        block_id, _ = _annotation_hit(conn, pid, term)
                    results.append(
                        {
                            "paper": _serialize_paper_row(conn, paper_row),
                            "snippet": snippet,
                            "match_field": match_field,
                            "block_id": block_id,
                        }
                    )
            except Exception:
                pass

        # Substring fallback handles CJK phrases (since unicode61 does not segment Chinese words) and punctuation terms.
        if not results or _contains_cjk(term):
            like = f"%{term}%"
            rows = conn.execute(
                """
                SELECT p.* FROM papers p
                WHERE p.title LIKE ? COLLATE NOCASE
                   OR p.authors_json LIKE ? COLLATE NOCASE
                   OR p.venue LIKE ? COLLATE NOCASE
                   OR p.venue_short LIKE ? COLLATE NOCASE
                   OR p.one_liner LIKE ? COLLATE NOCASE
                   OR p.card_json LIKE ? COLLATE NOCASE
                   OR p.note_md LIKE ? COLLATE NOCASE
                   OR p.body_text LIKE ? COLLATE NOCASE
                   OR p.id IN (
                       SELECT paper_id FROM highlights
                       WHERE quote LIKE ? COLLATE NOCASE OR comment LIKE ? COLLATE NOCASE
                   )
                ORDER BY p.updated_at DESC
                LIMIT 50
                """,
                [like] * 10,
            ).fetchall()
            for r in rows:
                if r["id"] in seen:
                    continue
                seen.add(r["id"])
                snippet = ""
                match_field = "title"
                card = parse_paper_card(r["card_json"])
                card_text = " · ".join(card[k] for k in ("problem", "method", "benchmarks", "findings", "limitations") if card[k])
                for field, raw_text in (
                    ("one_liner", r["one_liner"] or ""),
                    ("one_liner", card_text),
                    ("note", r["note_md"] or ""),
                    ("body", r["body_text"] or ""),
                ):
                    sn = _extract_plain_snippet(raw_text, term)
                    if sn:
                        snippet = sn
                        match_field = field
                        break
                block_id = ""
                if match_field in {"title", "body"}:
                    block_id, annotation = _annotation_hit(conn, r["id"], term)
                    if annotation:
                        snippet, match_field = annotation, "highlight"
                results.append(
                    {
                        "block_id": block_id,
                        "paper": _serialize_paper_row(conn, r),
                        "snippet": snippet,
                        "match_field": match_field,
                    }
                )

        return {"items": results}
