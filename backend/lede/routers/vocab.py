from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from ..db import get_descendant_collection_ids, utc_now
from ..models import VocabCreateRequest, VocabKind, VocabLevel, VocabMasteryUpdate, VocabMeaningUpdate, VocabNoteUpdate
from ..services.exporter import export_vocab_csv, export_vocab_markdown
from ..state import AppServices, get_services

router = APIRouter(prefix="/vocab", tags=["vocab"])


def _query_vocab(
    conn,
    *,
    collection_id: str | None = None,
    paper_id: str | None = None,
    mastery: VocabLevel | None = None,
    kind: VocabKind | None = None,
    q: str | None = None,
    sort: Literal["recent", "alpha"] = "recent",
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
    if kind:
        clauses.append("v.kind = ?")
        params.append(kind)
    if mastery:
        clauses.append("v.mastery = ?")
        params.append(mastery)
    if q and q.strip():
        term = q.strip().replace("!", "!!").replace("%", "!%").replace("_", "!_")
        like = f"%{term}%"
        clauses.append(
            "(v.term LIKE ? ESCAPE '!' OR v.lemma LIKE ? ESCAPE '!' "
            "OR v.meaning LIKE ? ESCAPE '!' OR v.source_sentence LIKE ? ESCAPE '!' OR v.note LIKE ? ESCAPE '!')"
        )
        params.extend([like] * 5)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    order = "v.term COLLATE NOCASE, " if sort == "alpha" else ""
    rows = conn.execute(
        f"""
        SELECT v.*, p.title AS paper_title, p.venue_short AS paper_venue_short, p.year AS paper_year
        FROM vocab_entries v
        JOIN papers p ON p.id = v.paper_id
        {where_sql}
        ORDER BY {order}v.created_at DESC, v.rowid DESC
        """,
        params,
    ).fetchall()
    return [dict(r) for r in rows]


@router.get("")
def list_vocab(
    sort: Literal["recent", "alpha"] = "recent",
    collection_id: str | None = Query(default=None),
    paper_id: str | None = Query(default=None),
    mastery: VocabLevel | None = None,
    kind: VocabKind | None = None,
    q: str | None = Query(default=None),
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        items = _query_vocab(conn, collection_id=collection_id, paper_id=paper_id, q=q, sort=sort, mastery=mastery, kind=kind)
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
        # Serialize repeated saves at the same source, including double clicks.
        conn.execute("BEGIN IMMEDIATE")
        dup = conn.execute(
            """
            SELECT id FROM vocab_entries
            WHERE paper_id = ? AND block_id = ? AND start_offset = ? AND end_offset = ?
            """,
            (payload.paper_id, payload.block_id, payload.start_offset, payload.end_offset),
        ).fetchone()
        if dup is not None:
            # Re-saving a selection should not replace a personal definition or note.
            if payload.meaning.strip():
                conn.execute(
                    "UPDATE vocab_entries SET meaning = ? WHERE id = ? AND meaning = ''",
                    (payload.meaning.strip(), dup["id"]),
                )
            vid = dup["id"]
        else:
            vid = f"v_{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO vocab_entries(
                    id, paper_id, block_id, start_offset, end_offset, term, lemma, phonetic, pos, meaning, source_sentence, kind, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    payload.kind,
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
    sort: Literal["recent", "alpha"] = "recent",
    format: str = Query(default="md", pattern="^(md|csv)$"),
    collection_id: str | None = Query(default=None),
    paper_id: str | None = Query(default=None),
    mastery: VocabLevel | None = None,
    kind: VocabKind | None = None,
    q: str | None = Query(default=None),
    services: AppServices = Depends(get_services),
) -> Response:
    with services.db.connect() as conn:
        items = _query_vocab(conn, collection_id=collection_id, paper_id=paper_id, q=q, sort=sort, mastery=mastery, kind=kind)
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


@router.patch("/{vocab_id}")
def edit_meaning(vocab_id: str, payload: VocabMeaningUpdate, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        cur = conn.execute("UPDATE vocab_entries SET meaning = ? WHERE id = ?", (payload.meaning, vocab_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Vocabulary entry not found.")
    return {"ok": True}


@router.patch("/{vocab_id}/note")
def edit_note(vocab_id: str, payload: VocabNoteUpdate, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        cur = conn.execute("UPDATE vocab_entries SET note = ? WHERE id = ?", (payload.note.strip(), vocab_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Vocabulary entry not found.")
    return {"ok": True}


@router.patch("/{vocab_id}/mastery")
def edit_mastery(vocab_id: str, payload: VocabMasteryUpdate, services: AppServices = Depends(get_services)) -> dict:
    # A word can mean different things in different contexts. Never overwrite the other senses.
    with services.db.connect() as conn:
        cur = conn.execute("UPDATE vocab_entries SET mastery = ? WHERE id = ?", (payload.mastery, vocab_id))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Vocabulary entry not found.")
    return {"ok": True}


@router.delete("/{vocab_id}")
def delete_vocab(vocab_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        cur = conn.execute("DELETE FROM vocab_entries WHERE id = ?", (vocab_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Vocabulary entry not found.")
    return {"ok": True}
