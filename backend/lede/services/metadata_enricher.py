from __future__ import annotations

import asyncio
import json
import re
import sqlite3
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field, replace
from pathlib import Path

import httpx

from .. import __version__
from ..db import utc_now
from ..settings_store import LLMSettings
from .llm_client import LLMClient
from .venues import derive_venue_short

ARXIV_RE = re.compile(r"\barXiv:\s*((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?/\d{7})(?:v\d+)?)\b", re.IGNORECASE)
DOI_RE = re.compile(r"\b(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)\b")
LOOKUP_BUDGET_SECONDS = 45.0
USER_AGENT = f"LedeReader/{__version__} (local-first academic reader)"


@dataclass
class EnrichedMetadata:
    title: str = ""
    authors: list[str] = field(default_factory=list)
    venue: str = ""
    venue_short: str = ""
    year: int | None = None
    doi: str = ""
    arxiv_id: str = ""
    abstract: str = ""
    sources: dict[str, str] = field(default_factory=dict)

    @classmethod
    def from_row(cls, row: sqlite3.Row) -> "EnrichedMetadata":
        return cls(
            title=row["title"], authors=json.loads(row["authors_json"]),
            venue=row["venue"], venue_short=row["venue_short"], year=row["year"],
            doi=row["doi"], arxiv_id=row["arxiv_id"], abstract=row["abstract"],
            sources=json.loads(row["meta_sources_json"] or "{}"),
        )

    def keep_manual(self, current: "EnrichedMetadata") -> None:
        # A deliberate blank, e.g. removing an incorrect DOI, is also an edit.
        for key in ("title", "authors", "venue", "venue_short", "year", "doi", "arxiv_id", "abstract"):
            if current.sources.get(key) == "manual":
                setattr(self, key, getattr(current, key))
                self.sources[key] = "manual"

    def save(self, conn: sqlite3.Connection, current: sqlite3.Row) -> None:
        """Merge edits made while a lookup was in flight. Caller owns the write transaction."""
        self.keep_manual(EnrichedMetadata.from_row(current))
        conn.execute(
            """
            UPDATE papers
            SET title = ?, authors_json = ?, first_author = ?, second_author = ?,
                venue = ?, venue_short = ?, year = ?, doi = ?, arxiv_id = ?,
                abstract = ?, meta_sources_json = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                self.title, json.dumps(self.authors, ensure_ascii=False),
                self.authors[0] if self.authors else "", self.authors[1] if len(self.authors) > 1 else "",
                self.venue, self.venue_short, self.year, self.doi, self.arxiv_id,
                self.abstract, json.dumps(self.sources, ensure_ascii=False), utc_now(), current["id"],
            ),
        )


def _clean_authors(authors: list[str]) -> list[str]:
    result: list[str] = []
    for raw in authors:
        cleaned = re.sub(r"[\d*†‡§¶∗]+$", "", raw.strip()).strip(" ,;")
        if cleaned and cleaned.lower() not in ("and", "et al", "et al."):
            result.append(cleaned)
    return result


def _is_preprint_venue(venue: str) -> bool:
    v = venue.strip().lower()
    return not v or "arxiv" in v or v == "corr" or "preprint" in v


def _title_similar(a: str, b: str) -> bool:
    na = re.sub(r"[^a-z0-9]+", " ", a.lower()).strip()
    nb = re.sub(r"[^a-z0-9]+", " ", b.lower()).strip()
    if not na or not nb:
        return False
    if na == nb:
        return True
    ta, tb = set(na.split()), set(nb.split())
    if not ta or not tb:
        return False
    return len(ta & tb) / max(len(ta), len(tb)) >= 0.78


async def lookup_arxiv(client: httpx.AsyncClient, arxiv_id: str) -> dict | None:
    resp = await client.get(
        "https://export.arxiv.org/api/query",
        params={"id_list": arxiv_id},
        headers={"User-Agent": USER_AGENT},
    )
    if resp.status_code != 200:
        return None
    root = ET.fromstring(resp.text)
    ns = {"a": "http://www.w3.org/2005/Atom", "x": "http://arxiv.org/schemas/atom"}
    entry = root.find("a:entry", ns)
    if entry is None:
        return None
    title_el = entry.find("a:title", ns)
    title = " ".join((title_el.text or "").split()) if title_el is not None else ""
    authors = [
        " ".join((el.text or "").split())
        for el in entry.findall("a:author/a:name", ns)
        if el.text and el.text.strip()
    ]
    pub_el = entry.find("a:published", ns)
    year = int(pub_el.text[:4]) if pub_el is not None and pub_el.text and pub_el.text[:4].isdigit() else None
    summary_el = entry.find("a:summary", ns)
    abstract = " ".join((summary_el.text or "").split()) if summary_el is not None else ""
    journal_el = entry.find("x:journal_ref", ns)
    doi_el = entry.find("x:doi", ns)
    venue = " ".join((journal_el.text or "").split()) if journal_el is not None and journal_el.text else "arXiv"
    return {
        "title": title,
        "authors": authors,
        "year": year,
        "venue": venue,
        "doi": (doi_el.text or "").strip() if doi_el is not None else "",
        "arxiv_id": arxiv_id,
        "abstract": abstract,
    }


async def lookup_crossref(client: httpx.AsyncClient, doi: str) -> dict | None:
    resp = await client.get(
        f"https://api.crossref.org/works/{doi}",
        headers={"User-Agent": USER_AGENT},
    )
    if resp.status_code != 200:
        return None
    msg = resp.json().get("message") or {}
    titles = msg.get("title") or []
    title = " ".join(str(titles[0]).split()) if titles else ""
    authors: list[str] = []
    for a in msg.get("author") or []:
        name = f"{a.get('given', '')} {a.get('family', '')}".strip() or str(a.get("name", "")).strip()
        if name:
            authors.append(name)
    containers = msg.get("container-title") or []
    venue = " ".join(str(containers[0]).split()) if containers else ""
    year = None
    for key in ("published-print", "published-online", "issued", "created"):
        parts = (msg.get(key) or {}).get("date-parts") or []
        if parts and parts[0] and isinstance(parts[0][0], int):
            year = parts[0][0]
            break
    return {"title": title, "authors": authors, "venue": venue, "year": year, "doi": doi}


async def lookup_semantic_scholar(
    client: httpx.AsyncClient, *, title: str, arxiv_id: str, doi: str
) -> dict | None:
    fields = "title,authors,venue,year,externalIds,abstract"
    headers = {"User-Agent": USER_AGENT}
    data = None
    if doi:
        r = await client.get(
            f"https://api.semanticscholar.org/graph/v1/paper/DOI:{doi}",
            params={"fields": fields},
            headers=headers,
        )
        if r.status_code == 200:
            data = r.json()
    if data is None and arxiv_id:
        r = await client.get(
            f"https://api.semanticscholar.org/graph/v1/paper/ARXIV:{arxiv_id}",
            params={"fields": fields},
            headers=headers,
        )
        if r.status_code == 200:
            data = r.json()
    if data is None and title and len(title) >= 10:
        r = await client.get(
            "https://api.semanticscholar.org/graph/v1/paper/search",
            params={"query": title, "limit": 3, "fields": fields},
            headers=headers,
        )
        if r.status_code == 200:
            for item in r.json().get("data") or []:
                if _title_similar(title, item.get("title") or ""):
                    data = item
                    break
    if not isinstance(data, dict):
        return None
    ext = data.get("externalIds") or {}
    return {
        "title": " ".join((data.get("title") or "").split()),
        "authors": [a.get("name", "").strip() for a in data.get("authors") or [] if a.get("name")],
        "venue": " ".join((data.get("venue") or "").split()),
        "year": data.get("year") if isinstance(data.get("year"), int) else None,
        "doi": (ext.get("DOI") or "").strip(),
        "arxiv_id": (ext.get("ArXiv") or "").strip(),
        "abstract": " ".join((data.get("abstract") or "").split()),
    }


def _apply_lookup(meta: EnrichedMetadata, record: dict | None) -> None:
    if not record:
        return
    if record.get("title") and (not meta.title or meta.sources.get("title") in ("file", "llm")):
        meta.title = record["title"]
        meta.sources["title"] = "lookup"
    if record.get("authors") and (not meta.authors or meta.sources.get("authors") in ("file", "llm")):
        cleaned = _clean_authors(record["authors"])
        if cleaned:
            meta.authors = cleaned
            meta.sources["authors"] = "lookup"
    new_venue = (record.get("venue") or "").strip()
    if new_venue and meta.sources.get("venue") != "manual" and (_is_preprint_venue(meta.venue) or not meta.venue):
        if not (_is_preprint_venue(new_venue) and meta.venue):
            meta.venue = new_venue
            meta.sources["venue"] = "lookup"
    if record.get("year") and (meta.year is None or _is_preprint_venue(meta.venue) is False and meta.sources.get("year") == "file"):
        meta.year = int(record["year"])
        meta.sources["year"] = "lookup"
    if record.get("doi") and not meta.doi:
        meta.doi = record["doi"]
        meta.sources["doi"] = "lookup"
    if record.get("arxiv_id") and not meta.arxiv_id:
        meta.arxiv_id = record["arxiv_id"]
        meta.sources["arxiv_id"] = "lookup"
    if record.get("abstract") and not meta.abstract:
        meta.abstract = record["abstract"]
        meta.sources["abstract"] = "lookup"


async def enrich_paper_metadata(
    *,
    front_matter: str,
    blocks: list[dict],
    pdf_meta: dict,
    fallback_title: str,
    llm_settings: LLMSettings,
    llm_client: LLMClient,
    existing: EnrichedMetadata | None = None,
    budget_seconds: float = LOOKUP_BUDGET_SECONDS,
    online_metadata: bool = False,
    llm_metadata: bool = False,
) -> EnrichedMetadata:
    meta = replace(existing, sources=dict(existing.sources)) if existing else EnrichedMetadata()
    deadline = asyncio.get_running_loop().time() + budget_seconds

    # 1. File-level cues from detected doc_title / abstract blocks, embedded metadata, and regex IDs.
    title_block = next((b["text"] for b in blocks if b.get("type") == "title" and b.get("text")), "")
    abstract_block = next((b["text"] for b in blocks if b.get("type") == "abstract" and b.get("text")), "")
    if not meta.title:
        candidate = title_block or (pdf_meta.get("title") or "").strip() or fallback_title
        meta.title = " ".join(candidate.split())
        meta.sources["title"] = "file"
    if not meta.abstract and abstract_block:
        meta.abstract = re.sub(r"^abstract[:.\s—-]+", "", abstract_block.strip(), flags=re.IGNORECASE)
        meta.sources["abstract"] = "file"
    if not meta.authors and pdf_meta.get("author"):
        split_authors = re.split(r"\s*;\s*|\s+and\s+|,\s*", pdf_meta["author"])
        cleaned = _clean_authors(split_authors)
        if cleaned:
            meta.authors = cleaned
            meta.sources["authors"] = "file"

    m_ax = ARXIV_RE.search(front_matter)
    if m_ax and (not meta.arxiv_id or re.sub(r"v\d+$", "", m_ax[1], flags=re.I).lower() == meta.arxiv_id.lower()):
        meta.arxiv_id = m_ax[1]
        meta.sources["arxiv_id"] = "file"
    if not meta.doi:
        m_doi = DOI_RE.search(front_matter)
        if m_doi:
            meta.doi = m_doi.group(1).rstrip(".,;)")
            meta.sources["doi"] = "file"

    # 2. Optional small LLM extraction over opening front-matter only (cheap on tokens).
    has_llm = bool(llm_settings.model.strip()) and (
        bool(llm_settings.api_key.strip())
        or any(h in llm_settings.base_url.lower() for h in ("127.0.0.1", "localhost", "::1"))
    )
    if llm_metadata and has_llm and front_matter.strip():
        try:
            extracted = await asyncio.wait_for(
                llm_client.extract_metadata(llm_settings, front_matter, pdf_meta),
                timeout=min(25.0, budget_seconds * 0.55),
            )
            if extracted.title and meta.sources.get("title") != "manual":
                meta.title = " ".join(extracted.title.split())
                meta.sources["title"] = "llm"
            cleaned_authors = _clean_authors(extracted.authors)
            if cleaned_authors and meta.sources.get("authors") != "manual":
                meta.authors = cleaned_authors
                meta.sources["authors"] = "llm"
            if extracted.venue and meta.sources.get("venue") != "manual":
                meta.venue = extracted.venue.strip()
                meta.sources["venue"] = "llm"
            if extracted.year and meta.sources.get("year") != "manual":
                meta.year = extracted.year
                meta.sources["year"] = "llm"
            if extracted.doi and not meta.doi:
                meta.doi = extracted.doi.strip()
                meta.sources["doi"] = "llm"
            if extracted.arxiv_id and not meta.arxiv_id:
                meta.arxiv_id = re.sub(r"^arXiv:", "", extracted.arxiv_id.strip(), flags=re.IGNORECASE)
                meta.sources["arxiv_id"] = "llm"
            if extracted.abstract and not meta.abstract:
                meta.abstract = extracted.abstract.strip()
                meta.sources["abstract"] = "llm"
        except Exception:
            pass

    # 3. Best-effort scholarly lookup strictly capped by budget_seconds; failures preserve existing fields.
    async def _run_lookups() -> None:
        timeout = httpx.Timeout(connect=6.0, read=12.0, write=6.0, pool=6.0)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
            if meta.arxiv_id:
                try:
                    _apply_lookup(meta, await lookup_arxiv(client, meta.arxiv_id))
                except Exception:
                    pass
            if meta.doi:
                try:
                    _apply_lookup(meta, await lookup_crossref(client, meta.doi))
                except Exception:
                    pass
            if _is_preprint_venue(meta.venue) or not meta.authors or meta.year is None:
                try:
                    _apply_lookup(
                        meta,
                        await lookup_semantic_scholar(
                            client,
                            title=meta.title if meta.title != fallback_title else title_block,
                            arxiv_id=meta.arxiv_id,
                            doi=meta.doi,
                        ),
                    )
                except Exception:
                    pass

    if online_metadata:
        if existing:
            meta.keep_manual(existing)
        try:
            await asyncio.wait_for(_run_lookups(), timeout=max(0, deadline - asyncio.get_running_loop().time()))
        except TimeoutError:
            pass

    if not meta.venue_short and meta.venue:
        meta.venue_short = derive_venue_short(meta.venue)
    elif meta.sources.get("venue") in ("llm", "lookup") and meta.venue:
        meta.venue_short = derive_venue_short(meta.venue)
    if existing:
        meta.keep_manual(existing)
    return meta


async def metadata_from_document(
    row: sqlite3.Row, parsed: dict, llm_settings: LLMSettings, llm_client: LLMClient,
    *, online_metadata: bool = False, llm_metadata: bool = False, parsing: bool = False,
) -> EnrichedMetadata:
    current = EnrichedMetadata.from_row(row)
    if parsing:
        # Prefer the document over a temporary filename, retaining imported IDs
        # and any manual or previously enriched fields on reparse.
        if current.sources.get("title") not in ("manual", "lookup", "llm"):
            current.title = ""
    fallback = Path(row["pdf_filename"] or row["title"]).stem.replace("_", " ").strip() or row["title"]
    return await enrich_paper_metadata(
        front_matter=parsed.get("front_matter_text", ""), blocks=parsed.get("blocks", []),
        pdf_meta=parsed.get("pdf_metadata", {}), fallback_title=fallback,
        llm_settings=llm_settings, llm_client=llm_client, existing=current,
        online_metadata=online_metadata, llm_metadata=llm_metadata,
    )
