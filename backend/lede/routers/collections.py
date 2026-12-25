from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, Depends, HTTPException

from ..db import get_descendant_collection_ids, parse_matrix_config, utc_now
from ..models import CollectionCreateRequest, CollectionUpdateRequest
from ..state import AppServices, get_services

router = APIRouter(tags=["collections"])


@router.get("/collections")
def list_collections(services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        rows = conn.execute(
            "SELECT id, name, parent_id, sort_order, color, note_md, matrix_config_json, created_at FROM collections ORDER BY sort_order ASC, created_at ASC"
        ).fetchall()
        links = conn.execute("SELECT paper_id, collection_id FROM paper_collections").fetchall()
        direct_papers: dict[str, set[str]] = {}
        for lk in links:
            direct_papers.setdefault(lk["collection_id"], set()).add(lk["paper_id"])

        items = []
        for r in rows:
            desc_ids = get_descendant_collection_ids(conn, r["id"])
            union_papers: set[str] = set()
            for did in desc_ids:
                union_papers.update(direct_papers.get(did, set()))
            note_md = r["note_md"] or ""
            items.append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "parent_id": r["parent_id"],
                    "sort_order": r["sort_order"],
                    "color": r["color"] or "",
                    "note_md": note_md,
                    "has_note": bool(note_md.strip()),
                    "matrix_config": parse_matrix_config(r["matrix_config_json"]),
                    "direct_count": len(direct_papers.get(r["id"], set())),
                    "paper_count": len(union_papers),
                    "created_at": r["created_at"],
                }
            )
        return {"items": items}


@router.post("/collections")
def create_collection(
    payload: CollectionCreateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    cid = f"c_{uuid.uuid4().hex[:10]}"
    now = utc_now()
    with services.db.connect() as conn:
        if payload.parent_id is not None:
            parent = conn.execute("SELECT id FROM collections WHERE id = ?", (payload.parent_id,)).fetchone()
            if parent is None:
                raise HTTPException(status_code=404, detail="Parent collection not found.")
        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) AS m FROM collections WHERE parent_id IS ?",
            (payload.parent_id,),
        ).fetchone()["m"]
        conn.execute(
            "INSERT INTO collections(id, name, parent_id, sort_order, color, note_md, created_at) VALUES (?, ?, ?, ?, ?, '', ?)",
            (cid, payload.name, payload.parent_id, int(max_order) + 1, payload.color, now),
        )
        return {
            "id": cid,
            "name": payload.name,
            "parent_id": payload.parent_id,
            "sort_order": int(max_order) + 1,
            "color": payload.color,
            "note_md": "",
            "has_note": False,
            "matrix_config": {},
            "direct_count": 0,
            "paper_count": 0,
            "created_at": now,
        }


@router.patch("/collections/{collection_id}")
def update_collection(
    collection_id: str,
    payload: CollectionUpdateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        row = conn.execute("SELECT * FROM collections WHERE id = ?", (collection_id,)).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail="Collection not found.")
        name = payload.name if payload.name is not None else row["name"]
        parent_id = None if payload.move_to_root else (payload.parent_id if payload.parent_id is not None else row["parent_id"])
        if parent_id is not None:
            desc = set(get_descendant_collection_ids(conn, collection_id))
            if parent_id in desc:
                raise HTTPException(status_code=400, detail="Cannot move a collection into itself or a sub-collection.")
            if conn.execute("SELECT 1 FROM collections WHERE id = ?", (parent_id,)).fetchone() is None:
                raise HTTPException(status_code=404, detail="Target parent collection not found.")
        sort_order = payload.sort_order if payload.sort_order is not None else row["sort_order"]
        color = payload.color if payload.color is not None else (row["color"] or "")
        note_md = payload.note_md if payload.note_md is not None else (row["note_md"] or "")
        matrix_config = parse_matrix_config(row["matrix_config_json"])
        if payload.matrix_config is not None:
            if payload.matrix_config.columns is not None:
                matrix_config["columns"] = payload.matrix_config.columns
            if payload.matrix_config.default_view is not None:
                matrix_config["default_view"] = payload.matrix_config.default_view
        matrix_config_json = json.dumps(matrix_config, ensure_ascii=False)
        conn.execute(
            "UPDATE collections SET name = ?, parent_id = ?, sort_order = ?, color = ?, note_md = ?, matrix_config_json = ? WHERE id = ?",
            (name, parent_id, sort_order, color, note_md, matrix_config_json, collection_id),
        )
        return {
            "id": collection_id,
            "name": name,
            "parent_id": parent_id,
            "sort_order": sort_order,
            "color": color,
            "note_md": note_md,
            "has_note": bool(note_md.strip()),
            "matrix_config": matrix_config,
            "created_at": row["created_at"],
        }


@router.delete("/collections/{collection_id}")
def delete_collection(collection_id: str, services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        cur = conn.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Collection not found.")
    return {"ok": True}


@router.post("/collections/{collection_id}/papers/{paper_id}")
def add_paper_to_collection(
    collection_id: str,
    paper_id: str,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        if conn.execute("SELECT 1 FROM collections WHERE id = ?", (collection_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Collection not found.")
        if conn.execute("SELECT 1 FROM papers WHERE id = ?", (paper_id,)).fetchone() is None:
            raise HTTPException(status_code=404, detail="Paper not found.")
        conn.execute(
            "INSERT OR IGNORE INTO paper_collections(paper_id, collection_id) VALUES (?, ?)",
            (paper_id, collection_id),
        )
    return {"ok": True, "collection_id": collection_id, "paper_id": paper_id}


@router.delete("/collections/{collection_id}/papers/{paper_id}")
def remove_paper_from_collection(
    collection_id: str,
    paper_id: str,
    services: AppServices = Depends(get_services),
) -> dict:
    with services.db.connect() as conn:
        conn.execute(
            "DELETE FROM paper_collections WHERE paper_id = ? AND collection_id = ?",
            (paper_id, collection_id),
        )
    return {"ok": True, "collection_id": collection_id, "paper_id": paper_id}


@router.get("/tags")
def list_tags(services: AppServices = Depends(get_services)) -> dict:
    with services.db.connect() as conn:
        rows = conn.execute(
            """
            SELECT t.id, t.name, COUNT(pt.paper_id) AS paper_count
            FROM tags t
            LEFT JOIN paper_tags pt ON pt.tag_id = t.id
            GROUP BY t.id
            HAVING paper_count > 0
            ORDER BY paper_count DESC, t.name COLLATE NOCASE ASC
            """
        ).fetchall()
        return {"items": [dict(r) for r in rows]}
