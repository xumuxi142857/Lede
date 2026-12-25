"""Read-only, explicit imports from the local Zotero personal library."""
from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import url2pathname

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import FileResponse

from ..state import AppServices, get_services


def _local_client(request: Request) -> None:
    if (not request.client or request.client.host not in {"127.0.0.1", "::1"}
            or request.headers.get("X-Lede-Zotero") != "read"):
        raise HTTPException(403, "Use the local Lede app to select Zotero files.")


router = APIRouter(prefix="/zotero", tags=["zotero"], dependencies=[Depends(_local_client)])
_BASE = "http://127.0.0.1:23119/api/users/0/items/"
_KEY = re.compile(r"[A-Z0-9]{8}")


async def _get(endpoint: str, **params: str) -> httpx.Response:
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=5, follow_redirects=False) as client:
            response = await client.get(_BASE + endpoint, params=params, headers={"Zotero-API-Version": "3"})
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Zotero unavailable") from exc
    if response.status_code == 403:
        raise HTTPException(403, "Enable the local API in Zotero Settings > Advanced.")
    if response.status_code != 200:
        raise HTTPException(502, "Zotero could not return the requested item.")
    return response


async def _list(endpoint: str, **params: str) -> list[dict]:
    response = await _get(endpoint, **params)
    try:
        values = response.json()
    except ValueError as exc:
        raise HTTPException(502, "Unexpected Zotero response.") from exc
    if not isinstance(values, list):
        raise HTTPException(502, "Unexpected Zotero response.")
    return [
        item["data"] for item in values if isinstance(item, dict) and isinstance(item.get("data"), dict)
        and _KEY.fullmatch(str(item["data"].get("key", "")))
    ]


def _extract_zotero_meta(d: dict) -> dict:
    authors: list[str] = []
    for creator in d.get("creators") or []:
        if not isinstance(creator, dict):
            continue
        if creator.get("creatorType") not in (None, "", "author"):
            continue
        first = str(creator.get("firstName") or "").strip()
        last = str(creator.get("lastName") or "").strip()
        full = f"{first} {last}".strip() or str(creator.get("name") or "").strip()
        if full:
            authors.append(full)
    venue = str(
        d.get("proceedingsTitle")
        or d.get("conferenceName")
        or d.get("publicationTitle")
        or d.get("bookTitle")
        or ""
    ).strip()
    date_raw = str(d.get("date") or "")
    m_year = re.search(r"\b(19\d{2}|20\d{2})\b", date_raw)
    year = int(m_year.group(1)) if m_year else None
    doi = str(d.get("DOI") or "").strip()
    extra = str(d.get("extra") or "")
    m_ax = re.search(r"arXiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)", extra, re.IGNORECASE)
    arxiv_id = m_ax.group(1) if m_ax else ""
    tags = [
        str(t.get("tag") or "").strip()
        for t in (d.get("tags") or [])
        if isinstance(t, dict) and str(t.get("tag") or "").strip()
    ]
    return {
        "title": str(d.get("title") or "").strip(),
        "authors": authors,
        "venue": venue,
        "year": year,
        "doi": doi,
        "arxiv_id": arxiv_id,
        "abstract": str(d.get("abstractNote") or "").strip(),
        "tags": tags[:20],
    }


@router.get("/papers")
async def search(q: str = Query(default="", max_length=160)) -> dict:
    values = await _list("top", q=q.strip(), limit="20", sort="dateModified", direction="desc")
    return {"items": [
        {
            "key": d["key"],
            "title": d["title"],
            "attachment": d.get("itemType") == "attachment",
            "meta": _extract_zotero_meta(d) if d.get("itemType") != "attachment" else None,
        }
        for d in values if d.get("title") and d.get("itemType") != "note"
        and (d.get("itemType") != "attachment" or d.get("contentType") == "application/pdf")
    ]}


def _check_key(key: str) -> None:
    if not _KEY.fullmatch(key):
        raise HTTPException(400, "Invalid attachment key.")


@router.get("/{key}/attachments")
async def attachments(key: str) -> dict:
    _check_key(key)
    values = await _list(f"{key}/children", itemType="attachment")
    return {"items": [
        {"key": d["key"], "title": d.get("filename") or d.get("title") or "PDF"}
        for d in values if d.get("contentType") == "application/pdf"
    ]}


@router.get("/{key}/pdf")
async def pdf(key: str, services: AppServices = Depends(get_services)):
    _check_key(key)
    response = await _get(f"{key}/file/view/url")
    url = urlsplit(response.text.strip())
    local = url2pathname(url.path) if url.scheme == "file" and not url.netloc else ""
    if not local or local.startswith(("//", "\\\\")) or not Path(local).is_absolute():
        raise HTTPException(404, "This PDF is not available on this computer.")
    path = Path(local)
    if path.suffix.lower() != ".pdf" or not path.is_file():
        raise HTTPException(404, "This PDF is not available on this computer.")
    if path.stat().st_size > services.config.max_upload_bytes:
        raise HTTPException(413, "The PDF exceeds the import size limit.")
    with path.open("rb") as f:
        if f.read(5) != b"%PDF-":
            raise HTTPException(400, "Invalid PDF attachment.")
    return FileResponse(path, media_type="application/pdf", filename=path.name)
