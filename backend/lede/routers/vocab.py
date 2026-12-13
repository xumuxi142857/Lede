from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..db import get_descendant_collection_ids, utc_now
from ..models import VocabCreateRequest
from ..services.exporter import export_vocab_csv, export_vocab_markdown
from ..state import AppServices, get_services

router = APIRouter(prefix="/vocab", tags=["vocab"])


def _query_vocab(
    conn,
    *,
    collection_id: str | None = None,
    paper_id: str | None = None,
    q: str | None = None,
) -> list[dict]:
    clauses: list[str] = []
    params: list = []
    if paper_id:
        clauses.append("v.paper_id = ?")
        params.append(paper_id)
    if collection_id:
        desc = get_descendant_collection_ids(conn, collection_id)
        ph = ",".join("?" for _ in desc)
        clauses.append(
            f"v.paper_id IN (SELECT paper_id FROM paper_collections WHERE collection_id IN ({ph}))"
        )
        params.extend(desc)
    if q and q.strip():
        like = f"%{q.strip()}%"
        clauses.append(
            "(v.term LIKE ? COLLATE NOCASE OR v.lemma LIKE ? COLLATE NOCASE OR v.meaning LIKE ? COLLATE NOCASE OR v.source_sentence LIKE ? COLLATE NOCASE)"
        )
        params.extend([like, like, like, like])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"""
        SELECT v.*, p.title AS paper_title, p.venue_short AS paper_venue_short, p.year AS paper_year
        FROM vocab_entries v
        JOIN papers p ON p.id = v.paper_id
        {where_sql}
        ORDER BY v.created_at DESC
        """,
        params,
    ).fetchall()
    return [dict(r) for r in rows]


@router.get("")
def list_vocab(
    collection_id: str | None = Query(default=None),
    paper_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        items = _query_vocab(conn, collection_id=collection_id, paper_id=paper_id, q=q)
        papers = conn.execute(
            "SELECT id, title FROM papers WHERE id IN (SELECT DISTINCT paper_id FROM vocab_entries) "
            "ORDER BY title COLLATE NOCASE"
        )
        return {"items": items, "total": len(items), "papers": [dict(row) for row in papers]}


@router.post("")
def create_vocab(
    payload: VocabCreateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    if payload.end_offset <= payload.start_offset:
        raise HTTPException(status_code=400, detail="Invalid text offset range.")
    now = utc_now()
    with services.db.connect() as conn:
        paper = conn.execute("SELECT id, title, venue_short, year FROM papers WHERE id = ?", (payload.paper_id,)).fetchone()
        if paper is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        dup = conn.execute(
            """
            SELECT id FROM vocab_entries
            WHERE paper_id = ? AND block_id = ? AND start_offset = ? AND end_offset = ?
            """,
            (payload.paper_id, payload.block_id, payload.start_offset, payload.end_offset),
        ).fetchone()
        if dup is not None:
            conn.execute(
                "UPDATE vocab_entries SET term = ?, lemma = ?, phonetic = ?, pos = ?, meaning = ?, source_sentence = ? WHERE id = ?",
                (
                    payload.term.strip(),
                    payload.lemma.strip(),
                    payload.phonetic.strip(),
                    payload.pos.strip(),
                    payload.meaning.strip(),
                    payload.source_sentence.strip(),
                    dup["id"],
                ),
            )
            vid = dup["id"]
        else:
            vid = f"v_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO vocab_entries(
                    id, paper_id, block_id, start_offset, end_offset, term, lemma, phonetic, pos, meaning, source_sentence, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    vid,
                    payload.paper_id,
                    payload.block_id,
                    payload.start_offset,
                    payload.end_offset,
                    payload.term.strip(),
                    payload.lemma.strip(),
                    payload.phonetic.strip(),
                    payload.pos.strip(),
                    payload.meaning.strip(),
                    payload.source_sentence.strip(),
                    now,
                ),
            )
        row = conn.execute(
            """
            SELECT v.*, p.title AS paper_title, p.venue_short AS paper_venue_short, p.year AS paper_year
            FROM vocab_entries v JOIN papers p ON p.id = v.paper_id
            WHERE v.id = ?
            """,
            (vid,),
        ).fetchone()
        return dict(row)


@router.get("/export")
def export_vocab(
    format: str = Query(default="md", pattern="^(md|csv)$"),
    collection_id: str | None = Query(default=None),
    paper_id: str | None = Query(default=None),
    q: str | None = Query(default=None),
    services: AppServices = Depends(get_services),
) -> Response:
    with services.db.connect() as conn:
        items = _query_vocab(conn, collection_id=collection_id, paper_id=paper_id, q=q)
    if format == "csv":
        return Response(
            content=export_vocab_csv(items),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="lede-vocabulary.csv"'},
        )
    return Response(
        content=export_vocab_markdown(items).encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="lede-vocabulary.md"'},
    )


@router.delete("/{vocab_id}")
def delete_vocab(vocab_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        cur = conn.execute("DELETE FROM vocab_entries WHERE id = ?", (vocab_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Vocabulary entry not found.")
    return {"ok": True}
