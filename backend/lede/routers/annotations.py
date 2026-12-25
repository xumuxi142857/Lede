from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException

from ..db import sync_paper_fts, utc_now
from ..models import (
    HighlightCreateRequest,
    HighlightUpdateRequest,
    PinnedTranslationCreateRequest,
    PinnedTranslationUpdateRequest,
)
from ..state import AppServices, get_services

router = APIRouter(tags=["annotations"])


@router.get("/papers/{paper_id}/annotations")
def get_paper_annotations(paper_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        if conn.execute("SELECT 1 FROM papers WHERE id = ?", (paper_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        highlights = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM highlights WHERE paper_id = ? ORDER BY created_at ASC", (paper_id,)
            ).fetchall()
        ]
        pinned = [
            {**dict(r), "collapsed": bool(r["collapsed"])}
            for r in conn.execute(
                "SELECT * FROM pinned_translations WHERE paper_id = ? ORDER BY created_at ASC", (paper_id,)
            ).fetchall()
        ]
        vocab = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM vocab_entries WHERE paper_id = ? ORDER BY created_at ASC", (paper_id,)
            ).fetchall()
        ]
        return {"highlights": highlights, "pinned_translations": pinned, "vocab": vocab}


@router.post("/papers/{paper_id}/highlights")
def create_highlight(
    paper_id: str,
    payload: HighlightCreateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    if payload.end_offset <= payload.start_offset:
        raise HTTPException(status_code=400, detail="Invalid highlight offset range.")
    hid = f"h_{uuid.uuid4().hex[:12]}"
    now = utc_now()
    with services.db.connect() as conn:
        if conn.execute("SELECT 1 FROM papers WHERE id = ?", (paper_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        conn.execute(
            """
            INSERT INTO highlights(
                id, paper_id, block_id, start_offset, end_offset, quote, color, style, comment, card_field, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                hid,
                paper_id,
                payload.block_id,
                payload.start_offset,
                payload.end_offset,
                payload.quote.strip(),
                payload.color,
                payload.style,
                payload.comment.strip(),
                payload.card_field,
                now,
                now,
            ),
        )
        sync_paper_fts(conn, paper_id)
        row = conn.execute("SELECT * FROM highlights WHERE id = ?", (hid,)).fetchone()
        return dict(row)


@router.patch("/highlights/{highlight_id}")
def update_highlight(
    highlight_id: str,
    payload: HighlightUpdateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM highlights WHERE id = ?", (highlight_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Highlight not found.")
        color = payload.color if payload.color is not None else row["color"]
        comment = payload.comment.strip() if payload.comment is not None else row["comment"]
        card_field = payload.card_field if payload.card_field is not None else row["card_field"]
        conn.execute(
            "UPDATE highlights SET color = ?, style = ?, comment = ?, card_field = ?, updated_at = ? WHERE id = ?",
            (color, payload.style or row["style"], comment, card_field, utc_now(), highlight_id),
        )
        sync_paper_fts(conn, row["paper_id"])
        updated = conn.execute("SELECT * FROM highlights WHERE id = ?", (highlight_id,)).fetchone()
        return dict(updated)


@router.delete("/highlights/{highlight_id}")
def delete_highlight(highlight_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT paper_id FROM highlights WHERE id = ?", (highlight_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Highlight not found.")
        conn.execute("DELETE FROM highlights WHERE id = ?", (highlight_id,))
        sync_paper_fts(conn, row["paper_id"])
    return {"ok": True}


@router.post("/papers/{paper_id}/pinned-translations")
def create_pinned_translation(
    paper_id: str,
    payload: PinnedTranslationCreateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    if payload.end_offset <= payload.start_offset:
        raise HTTPException(status_code=400, detail="Invalid pinned translation range.")
    pid = f"pt_{uuid.uuid4().hex[:12]}"
    now = utc_now()
    with services.db.connect() as conn:
        if conn.execute("SELECT 1 FROM papers WHERE id = ?", (paper_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        conn.execute(
            """
            INSERT INTO pinned_translations(
                id, paper_id, block_id, start_offset, end_offset, source_text, translation, note, collapsed, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (
                pid,
                paper_id,
                payload.block_id,
                payload.start_offset,
                payload.end_offset,
                payload.source_text.strip(),
                payload.translation.strip(),
                payload.note.strip(),
                now,
            ),
        )
        row = conn.execute("SELECT * FROM pinned_translations WHERE id = ?", (pid,)).fetchone()
        return {**dict(row), "collapsed": bool(row["collapsed"])}


@router.patch("/pinned-translations/{pinned_id}")
def update_pinned_translation(
    pinned_id: str,
    payload: PinnedTranslationUpdateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM pinned_translations WHERE id = ?", (pinned_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Pinned translation not found.")
        collapsed = (1 if payload.collapsed else 0) if payload.collapsed is not None else row["collapsed"]
        note = payload.note.strip() if payload.note is not None else row["note"]
        conn.execute(
            "UPDATE pinned_translations SET collapsed = ?, note = ? WHERE id = ?",
            (collapsed, note, pinned_id),
        )
        updated = conn.execute("SELECT * FROM pinned_translations WHERE id = ?", (pinned_id,)).fetchone()
        return {**dict(updated), "collapsed": bool(updated["collapsed"])}


@router.delete("/pinned-translations/{pinned_id}")
def delete_pinned_translation(pinned_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        cur = conn.execute("DELETE FROM pinned_translations WHERE id = ?", (pinned_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Pinned translation not found.")
    return {"ok": True}
