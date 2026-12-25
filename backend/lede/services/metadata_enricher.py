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
from .pdf_parser import extract_page1_raw_text
from .venues import VENUE_PATTERNS, derive_venue_short, match_known_venue

ARXIV_RE = re.compile(
    r"\barXiv[:\s_-]*((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?/\d{7})(?:v\d+)?)\b",
    re.IGNORECASE,
)
ARXIV_STAMP_DATE_RE = re.compile(
    r"arXiv:\s*(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z-]+)?/\d{7})(?:v\d+)?\s*(?:\[[^\]]+\]\s*)?"
    r"(?:\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+)?(19\d{2}|20\d{2})\b",
    re.IGNORECASE,
)
BARE_ARXIV_FILENAME_RE = re.compile(r"^(\d{4}\.\d{4,5}(?:v\d+)?)$", re.IGNORECASE)
DOI_RE = re.compile(r"\b(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)\b")
YEAR_RE = re.compile(r"\b(19[89]\d|20[0-3]\d)\b")
VENUE_CUE_RE = re.compile(
    r"(?:proceedings\s+of|findings\s+of|annual\s+meeting\s+of|international\s+conference\s+on|"
    r"conference\s+on|transactions\s+on|journal\s+of|published\s+as\s+a\s+conference\s+paper|"
    r"accepted\s+(?:at|to|in)|appears\s+in|to\s+appear\s+in|advances\s+in\s+neural\s+information|"
    r"©\s*(?:19|20)\d{2}|copyright\s*(?:©\s*)?(?:19|20)\d{2}|arxiv\s+preprint)",
    re.IGNORECASE,
)
FILENAME_COMPACT_VENUE_RE = re.compile(
    r"(?<![A-Za-z0-9])("
    r"ACL|EMNLP|NAACL|EACL|TACL|COLING|LREC|NeurIPS|NIPS|ICML|ICLR|JMLR|"
    r"CVPR|ICCV|ECCV|TPAMI|IJCV|AAAI|IJCAI|SIGIR|KDD|SIGKDD|WWW|VLDB|SIGMOD|CHI|"
    r"ICASSP|INTERSPEECH|ICMI|AISTATS|UAI|WSDM|CIKM|CoRL|ICRA|TMM|TASLP|TIP|TKDE|TNNLS"
    r")[\s_-]*((?:19|20)\d{2})(?![A-Za-z0-9])",
    re.IGNORECASE,
)
AFFILIATION_STOP_RE = re.compile(
    r"(?:"
    r"https?://|www\.|[\w.+-]+@[\w.-]+|\{[^}]+\}@|"
    r"\b(?:University|Universiti|Department|Dept\.?|School\s+of|Institute|College|"
    r"Laboratory|Lab\b|Research\s+Center|Research\s+Centre|Faculty\s+of|Academy|"
    r"Ubiquitous\s+Knowledge|National\s+Research|Project\s+Page|Code\s*:|GitHub|Hugging\s*Face)\b"
    r")",
    re.IGNORECASE,
)
LOOKUP_BUDGET_SECONDS = 45.0
USER_AGENT = f"LedeReader/{__version__} (local-first academic reader)"

_WEAK_SOURCES = frozenset({"", "file", "file_date", "filename"})
_OVERWRITABLE_BY_LOOKUP = frozenset({"", "file", "file_date", "filename", "llm"})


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
            title=row["title"],
            authors=json.loads(row["authors_json"]),
            venue=row["venue"],
            venue_short=row["venue_short"],
            year=row["year"],
            doi=row["doi"],
            arxiv_id=row["arxiv_id"],
            abstract=row["abstract"],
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
                self.title,
                json.dumps(self.authors, ensure_ascii=False),
                self.authors[0] if self.authors else "",
                self.authors[1] if len(self.authors) > 1 else "",
                self.venue,
                self.venue_short,
                self.year,
                self.doi,
                self.arxiv_id,
                self.abstract,
                json.dumps(self.sources, ensure_ascii=False),
                utc_now(),
                current["id"],
            ),
        )


def _clean_authors(authors: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for raw in authors:
        cleaned = re.sub(r"[\d*†‡§¶∗,;\s]+$", "", raw.strip())
        cleaned = re.sub(r"^[\d*†‡§¶∗,;\s]+", "", cleaned).strip(" ,;·•")
        cleaned = " ".join(cleaned.split())
        if not cleaned or cleaned.lower() in ("and", "et al", "et al.", "authors", "anonymous"):
            continue
        if cleaned.lower() in seen:
            continue
        seen.add(cleaned.lower())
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


def _year_from_arxiv_id(arxiv_id: str) -> int | None:
    m = re.match(r"^(\d{2})(\d{2})\.\d{4,5}", (arxiv_id or "").strip())
    if not m:
        return None
    yy = int(m.group(1))
    mm = int(m.group(2))
    if 1 <= mm <= 12:
        year = 2000 + yy if yy <= 35 else 1900 + yy
        if 1991 <= year <= 2035:
            return year
    return None


def _year_from_pdf_date(raw_date: str) -> int | None:
    m = re.search(r"D:(19\d{2}|20\d{2})", raw_date or "")
    if not m:
        return None
    y = int(m.group(1))
    return y if 1980 <= y <= 2035 else None


def extract_header_venue_and_year(page1_raw_text: str, pdf_meta: dict) -> tuple[str, int | None]:
    """Extract formal conference/journal venue and year from unfiltered page-1 headers/footers."""
    if not page1_raw_text and not pdf_meta:
        return "", None
    lines = [line.strip() for line in (page1_raw_text or "").splitlines() if line.strip()]
    # Only scan header/footer bands so references or body mentions never produce false positives.
    band_lines = lines[:10] + (lines[-8:] if len(lines) > 10 else [])
    for key in ("subject", "keywords"):
        val = (pdf_meta.get(key) or "").strip()
        if val:
            band_lines.append(val)

    best_venue = ""
    best_year: int | None = None

    # Check sliding 2-line windows in the header/footer band for venue + copyright/year pairs.
    for idx in range(len(band_lines)):
        line = band_lines[idx]
        window = line if idx + 1 >= len(band_lines) else f"{line} {band_lines[idx + 1]}"
        if not VENUE_CUE_RE.search(line) and not VENUE_CUE_RE.search(window):
            continue
        matched_short = match_known_venue(window)
        if matched_short:
            # Prefer a clean formal venue phrase over bare "arXiv"
            if matched_short.lower() == "arxiv" and best_venue and not _is_preprint_venue(best_venue):
                continue
            venue_text = line
            if not match_known_venue(line):
                venue_text = window
            # Trim page numbers / copyright tail from the full venue display string
            venue_text = re.sub(r",?\s*pages?\s+\d[\d–—-]*.*$", "", venue_text, flags=re.I).strip(" ,;.")
            venue_text = re.sub(r"\s*©.*$", "", venue_text).strip(" ,;.")
            if not venue_text or len(venue_text) > 180:
                venue_text = matched_short
            if not best_venue or (_is_preprint_venue(best_venue) and not _is_preprint_venue(venue_text)):
                best_venue = venue_text
            m_year = YEAR_RE.search(window)
            if m_year and (best_year is None or not _is_preprint_venue(venue_text)):
                best_year = int(m_year.group(1))
            if best_venue and not _is_preprint_venue(best_venue) and best_year is not None:
                break

    if best_year is None:
        m_stamp = ARXIV_STAMP_DATE_RE.search(page1_raw_text or "")
        if m_stamp:
            best_year = int(m_stamp.group(1))

    return best_venue, best_year


def extract_authors_from_front_matter(front_matter: str, title: str = "") -> list[str]:
    """Heuristic offline extraction of first-page author names between title and Abstract."""
    text = (front_matter or "").strip()
    if not text:
        return []
    # Cut everything from Abstract onwards
    m_abs = re.search(r"(?:^|\n)\s*abstract\b", text, re.IGNORECASE)
    head = text[: m_abs.start()] if m_abs else text[:1200]
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n+", head) if p.strip()]
    if not paragraphs:
        return []

    # Drop leading paragraph(s) that match the title or page-1 proceedings header
    norm_title = re.sub(r"[^a-z0-9]+", "", (title or "").lower())
    candidates_chunks: list[str] = []
    for idx, para in enumerate(paragraphs):
        norm_p = re.sub(r"[^a-z0-9]+", "", para.lower())
        if idx == 0 and (
            (norm_title and (norm_p == norm_title or norm_title in norm_p or norm_p in norm_title))
            or VENUE_CUE_RE.search(para)
        ):
            continue
        if re.match(r"^(?:\d+\s*[A-Z]|\d+[A-Z]|[\w.+-]+@|\{[^}]+\}@|https?://|www\.)", para):
            if candidates_chunks:
                break
            continue
        if AFFILIATION_STOP_RE.match(para):
            if candidates_chunks:
                break
            continue
        # Truncate inline affiliation/email/numbered-footnote tail inside the author paragraph
        trimmed = para
        m_stop = AFFILIATION_STOP_RE.search(trimmed)
        if m_stop:
            trimmed = trimmed[: m_stop.start()].strip()
        m_num_aff = re.search(r"\s+\d+\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,4}", trimmed)
        if m_num_aff and m_num_aff.start() > 4:
            # Verify the part after number looks like an affiliation (or after comma-separated authors)
            before = trimmed[: m_num_aff.start()]
            if re.search(r"[\d*†‡§¶∗]$", before.strip()):
                trimmed = before.strip()
        if trimmed:
            candidates_chunks.append(trimmed)
        if len(candidates_chunks) >= 3:
            break

    if not candidates_chunks:
        return []
    joined = "\n".join(candidates_chunks)
    # Split on explicit separators and author superscript markers followed by a capitalized name
    joined = re.sub(
        r"(?<=[A-Za-z])(?:[*†‡§¶∗]+|\d+(?:\s*,\s*\d+)*)\s*(?=[A-Z])",
        ", ",
        joined,
    )
    parts = re.split(r"\s*[,;\n]+\s*|\s+\band\b\s+", joined)
    authors: list[str] = []
    for part in parts:
        cleaned = re.sub(r"[\d*†‡§¶∗]+$", "", part.strip()).strip(" ,;·•-")
        cleaned = re.sub(r"^[\d*†‡§¶∗]+", "", cleaned).strip(" ,;·•-")
        cleaned = " ".join(cleaned.split())
        if not cleaned or len(cleaned) < 3 or len(cleaned) > 60:
            continue
        if "@" in cleaned or "/" in cleaned or re.search(r"\d", cleaned):
            continue
        words = cleaned.split()
        if not (1 <= len(words) <= 5):
            continue
        # Allow org author like "DeepSeek-AI" or standard multi-word capitalized person names
        if len(words) == 1 and "-" not in cleaned:
            continue
        if not all(re.match(r"^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'.-]*$", w) or w.lower() in {"de", "van", "von", "del", "da", "la", "le", "di"} for w in words):
            continue
        if AFFILIATION_STOP_RE.search(cleaned):
            continue
        authors.append(cleaned)
    return _clean_authors(authors)[:40]


def extract_filename_hints(filename: str) -> dict:
    """Extract weak fallback hints (arXiv ID, venue, year) from the PDF filename."""
    stem = Path(filename or "").stem.strip()
    if not stem:
        return {}
    hints: dict = {}

    m_bare = BARE_ARXIV_FILENAME_RE.match(stem)
    if m_bare:
        hints["arxiv_id"] = m_bare.group(1)
    else:
        m_ax = ARXIV_RE.search(stem)
        if m_ax:
            hints["arxiv_id"] = m_ax.group(1)

    # Compact venue+year token such as ACL2026, EMNLP_2026, ICML-2025
    m_compact = FILENAME_COMPACT_VENUE_RE.search(stem)
    if m_compact:
        venue_short = derive_venue_short(m_compact.group(1))
        if venue_short:
            hints["venue"] = venue_short
            hints["venue_short"] = venue_short
        hints["year"] = int(m_compact.group(2))
    else:
        tokens = [t for t in re.split(r"[\s_.\-()\[\]]+", stem) if t]
        for tok in tokens:
            if "year" not in hints and re.fullmatch(r"(?:19[89]\d|20[0-3]\d)", tok):
                hints["year"] = int(tok)
            if "venue" not in hints and len(tok) >= 3:
                matched = match_known_venue(tok)
                if matched and matched.lower() != "arxiv":
                    hints["venue"] = matched
                    hints["venue_short"] = matched

    if "arxiv_id" in hints:
        if "year" not in hints:
            ay = _year_from_arxiv_id(hints["arxiv_id"])
            if ay:
                hints["year"] = ay
        if "venue" not in hints:
            hints["venue"] = "arXiv"
            hints["venue_short"] = "arXiv"

    return hints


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


def _parse_openalex_work(work: dict) -> dict:
    title = " ".join((work.get("display_name") or work.get("title") or "").split())
    authors = [
        (a.get("author") or {}).get("display_name", "").strip()
        for a in (work.get("authorships") or [])
        if isinstance(a, dict) and (a.get("author") or {}).get("display_name")
    ]
    # Prefer a non-preprint formal publication source across locations
    venue = ""
    candidates: list[str] = []
    primary = ((work.get("primary_location") or {}).get("source") or {}).get("display_name") or ""
    if primary:
        candidates.append(primary)
    for loc in work.get("locations") or []:
        src = ((loc or {}).get("source") or {}).get("display_name") or ""
        if src and src not in candidates:
            candidates.append(src)
    for cand in candidates:
        if not _is_preprint_venue(cand):
            venue = " ".join(cand.split())
            break
    if not venue and candidates:
        venue = " ".join(candidates[0].split())

    raw_doi = str(work.get("doi") or "").strip()
    doi = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", raw_doi, flags=re.I)
    arxiv_id = ""
    if doi.lower().startswith("10.48550/arxiv."):
        arxiv_id = doi.split("arxiv.", 1)[-1]
        doi = ""
    year = work.get("publication_year")
    return {
        "title": title,
        "authors": authors,
        "venue": venue,
        "year": int(year) if isinstance(year, int) else None,
        "doi": doi,
        "arxiv_id": arxiv_id,
    }


async def lookup_openalex(
    client: httpx.AsyncClient, *, title: str, arxiv_id: str, doi: str
) -> dict | None:
    headers = {"User-Agent": USER_AGENT}
    work = None
    if doi:
        r = await client.get(f"https://api.openalex.org/works/https://doi.org/{doi}", headers=headers)
        if r.status_code == 200:
            work = r.json()
    if work is None and arxiv_id:
        base_ax = re.sub(r"v\d+$", "", arxiv_id.strip(), flags=re.I)
        r = await client.get(
            f"https://api.openalex.org/works/https://doi.org/10.48550/arXiv.{base_ax}",
            headers=headers,
        )
        if r.status_code == 200:
            work = r.json()
    if work is None and title and len(title) >= 10:
        r = await client.get(
            "https://api.openalex.org/works",
            params={"search": title, "per-page": "3"},
            headers=headers,
        )
        if r.status_code == 200:
            for item in r.json().get("results") or []:
                if _title_similar(title, item.get("display_name") or item.get("title") or ""):
                    work = item
                    break
    if not isinstance(work, dict):
        return None
    return _parse_openalex_work(work)


async def lookup_dblp(client: httpx.AsyncClient, *, title: str) -> dict | None:
    if not title or len(title) < 10:
        return None
    r = await client.get(
        "https://dblp.org/search/publ/api",
        params={"q": title, "format": "json", "h": "5"},
        headers={"User-Agent": USER_AGENT},
    )
    if r.status_code != 200:
        return None
    hits = (((r.json().get("result") or {}).get("hits") or {}).get("hit")) or []
    best_formal = None
    best_any = None
    for h in hits:
        info = h.get("info") if isinstance(h, dict) else None
        if not isinstance(info, dict):
            continue
        hit_title = " ".join(str(info.get("title") or "").rstrip(".").split())
        if not _title_similar(title, hit_title):
            continue
        raw_authors = (info.get("authors") or {}).get("author") or []
        if isinstance(raw_authors, dict):
            raw_authors = [raw_authors]
        authors = []
        for a in raw_authors:
            name = a.get("text", "") if isinstance(a, dict) else str(a)
            # DBLP appends disambiguation numbers like "0001"
            name = re.sub(r"\s+\d{4}$", "", name.strip())
            if name:
                authors.append(name)
        venue = " ".join(str(info.get("venue") or "").split())
        year_raw = str(info.get("year") or "")
        year = int(year_raw) if year_raw.isdigit() else None
        doi = str(info.get("doi") or "").strip()
        record = {"title": hit_title, "authors": authors, "venue": venue, "year": year, "doi": doi}
        if not _is_preprint_venue(venue):
            best_formal = record
            break
        if best_any is None:
            best_any = record
    return best_formal or best_any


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
        if r.status_code == 429:
            return None
        if r.status_code == 200:
            data = r.json()
    if data is None and arxiv_id:
        base_ax = re.sub(r"v\d+$", "", arxiv_id.strip(), flags=re.I)
        r = await client.get(
            f"https://api.semanticscholar.org/graph/v1/paper/ARXIV:{base_ax}",
            params={"fields": fields},
            headers=headers,
        )
        if r.status_code == 429:
            return None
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
    if record.get("title") and (not meta.title or meta.sources.get("title") in _OVERWRITABLE_BY_LOOKUP):
        meta.title = record["title"]
        meta.sources["title"] = "lookup"
    if record.get("authors") and meta.sources.get("authors") != "manual":
        cleaned = _clean_authors(record["authors"])
        if cleaned and (
            not meta.authors
            or meta.sources.get("authors") in _OVERWRITABLE_BY_LOOKUP
            or (not _is_preprint_venue(record.get("venue") or "") and len(cleaned) > len(meta.authors))
        ):
            meta.authors = cleaned
            meta.sources["authors"] = "lookup"
    new_venue = (record.get("venue") or "").strip()
    if new_venue and meta.sources.get("venue") != "manual":
        cur_preprint = _is_preprint_venue(meta.venue)
        new_preprint = _is_preprint_venue(new_venue)
        cur_weak = meta.sources.get("venue", "") in ("", "filename", "file_date")
        if not meta.venue or (cur_preprint and not new_preprint) or (cur_weak and not new_preprint):
            meta.venue = new_venue
            meta.sources["venue"] = "lookup"
    if record.get("year") and meta.sources.get("year") != "manual":
        if (
            meta.year is None
            or meta.sources.get("year") in ("filename", "file_date")
            or (not _is_preprint_venue(new_venue) and meta.sources.get("year") in ("file", "lookup"))
        ):
            meta.year = int(record["year"])
            meta.sources["year"] = "lookup"
    if record.get("doi") and not meta.doi and meta.sources.get("doi") != "manual":
        meta.doi = record["doi"]
        meta.sources["doi"] = "lookup"
    if record.get("arxiv_id") and not meta.arxiv_id and meta.sources.get("arxiv_id") != "manual":
        meta.arxiv_id = record["arxiv_id"]
        meta.sources["arxiv_id"] = "lookup"
    if record.get("abstract") and not meta.abstract and meta.sources.get("abstract") != "manual":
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
    page1_raw_text: str = "",
    pdf_filename: str = "",
    existing: EnrichedMetadata | None = None,
    budget_seconds: float = LOOKUP_BUDGET_SECONDS,
    online_metadata: bool = False,
    llm_metadata: bool = False,
) -> EnrichedMetadata:
    meta = replace(existing, sources=dict(existing.sources)) if existing else EnrichedMetadata()
    deadline = asyncio.get_running_loop().time() + budget_seconds

    # Stage 1: Offline extraction from page-1 raw text (headers/footers/arXiv stamp), blocks, and embedded PDF metadata.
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
    if not meta.authors and front_matter:
        inferred_authors = extract_authors_from_front_matter(front_matter, title=meta.title)
        if inferred_authors:
            meta.authors = inferred_authors
            meta.sources["authors"] = "file"

    combined_p1 = "\n\n".join(p for p in (page1_raw_text, front_matter) if p)
    m_ax = ARXIV_RE.search(combined_p1)
    if m_ax and meta.sources.get("arxiv_id") != "manual":
        if not meta.arxiv_id or re.sub(r"v\d+$", "", m_ax[1], flags=re.I).lower() == meta.arxiv_id.lower():
            meta.arxiv_id = m_ax[1]
            meta.sources["arxiv_id"] = "file"
    if not meta.doi and meta.sources.get("doi") != "manual":
        m_doi = DOI_RE.search(combined_p1)
        if m_doi:
            meta.doi = m_doi.group(1).rstrip(".,;)")
            meta.sources["doi"] = "file"

    hdr_venue, hdr_year = extract_header_venue_and_year(page1_raw_text, pdf_meta)
    if hdr_venue and meta.sources.get("venue") != "manual":
        if not meta.venue or (_is_preprint_venue(meta.venue) and not _is_preprint_venue(hdr_venue)) or meta.sources.get("venue") == "filename":
            meta.venue = hdr_venue
            meta.sources["venue"] = "file"
    if hdr_year is not None and meta.sources.get("year") != "manual":
        if meta.year is None or meta.sources.get("year") in ("filename", "file_date"):
            meta.year = hdr_year
            meta.sources["year"] = "file"

    if meta.arxiv_id:
        if not meta.venue and meta.sources.get("venue") != "manual":
            meta.venue = "arXiv"
            meta.sources["venue"] = "file"
        if meta.year is None and meta.sources.get("year") != "manual":
            ax_year = _year_from_arxiv_id(meta.arxiv_id)
            if ax_year:
                meta.year = ax_year
                meta.sources["year"] = "file"

    # Stage 2: Filename weak fallback hints (lowest priority; overridden by Stage 1/3/4 or manual).
    fn_hints = extract_filename_hints(pdf_filename)
    if fn_hints.get("arxiv_id") and not meta.arxiv_id and meta.sources.get("arxiv_id") != "manual":
        meta.arxiv_id = fn_hints["arxiv_id"]
        meta.sources["arxiv_id"] = "filename"
    if fn_hints.get("venue") and meta.sources.get("venue") != "manual":
        if not meta.venue or (_is_preprint_venue(meta.venue) and not _is_preprint_venue(fn_hints["venue"])):
            meta.venue = fn_hints["venue"]
            meta.sources["venue"] = "filename"
    if fn_hints.get("year") and meta.year is None and meta.sources.get("year") != "manual":
        meta.year = fn_hints["year"]
        meta.sources["year"] = "filename"

    # Stage 3: Optional LLM extraction over opening front-matter + page-1 header/footer band.
    has_llm = bool(llm_settings.model.strip()) and (
        bool(llm_settings.api_key.strip())
        or any(h in llm_settings.base_url.lower() for h in ("127.0.0.1", "localhost", "::1"))
    )
    llm_opening = front_matter
    if page1_raw_text:
        p1_head = page1_raw_text[:600].strip()
        p1_tail = page1_raw_text[-400:].strip() if len(page1_raw_text) > 700 else ""
        header_hint = "\n".join(p for p in (p1_head, p1_tail) if p)
        llm_opening = f"[Page 1 header/footer cues]\n{header_hint}\n\n[Front matter]\n{front_matter}"
    if llm_metadata and has_llm and llm_opening.strip():
        try:
            extracted = await asyncio.wait_for(
                llm_client.extract_metadata(llm_settings, llm_opening[:2600], pdf_meta),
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
                if not meta.venue or _is_preprint_venue(meta.venue) or not _is_preprint_venue(extracted.venue):
                    meta.venue = extracted.venue.strip()
                    meta.sources["venue"] = "llm"
            if extracted.year and meta.sources.get("year") != "manual":
                meta.year = extracted.year
                meta.sources["year"] = "llm"
            if extracted.doi and not meta.doi and meta.sources.get("doi") != "manual":
                meta.doi = extracted.doi.strip()
                meta.sources["doi"] = "llm"
            if extracted.arxiv_id and not meta.arxiv_id and meta.sources.get("arxiv_id") != "manual":
                meta.arxiv_id = re.sub(r"^arXiv:", "", extracted.arxiv_id.strip(), flags=re.IGNORECASE)
                meta.sources["arxiv_id"] = "llm"
            if extracted.abstract and not meta.abstract and meta.sources.get("abstract") != "manual":
                meta.abstract = extracted.abstract.strip()
                meta.sources["abstract"] = "llm"
        except Exception:
            pass

    # Stage 4: Multi-source free scholarly lookup (arXiv -> Crossref -> OpenAlex -> DBLP -> Semantic Scholar).
    async def _run_lookups() -> None:
        timeout = httpx.Timeout(connect=5.0, read=10.0, write=5.0, pool=5.0)
        search_title = meta.title if meta.title != fallback_title else (title_block or meta.title)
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
            needs_more = lambda: (
                _is_preprint_venue(meta.venue)
                or meta.sources.get("venue") == "filename"
                or not meta.authors
                or meta.year is None
                or meta.sources.get("year") in ("filename", "file_date")
            )
            if needs_more():
                try:
                    _apply_lookup(
                        meta,
                        await lookup_openalex(
                            client, title=search_title, arxiv_id=meta.arxiv_id, doi=meta.doi
                        ),
                    )
                except Exception:
                    pass
            if needs_more():
                try:
                    _apply_lookup(meta, await lookup_dblp(client, title=search_title))
                except Exception:
                    pass
            if needs_more():
                try:
                    _apply_lookup(
                        meta,
                        await lookup_semantic_scholar(
                            client, title=search_title, arxiv_id=meta.arxiv_id, doi=meta.doi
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

    # Final ultra-weak year fallback from PDF CreationDate only if still missing
    if meta.year is None and meta.sources.get("year") != "manual":
        cd_year = _year_from_pdf_date(pdf_meta.get("creation_date", ""))
        if cd_year:
            meta.year = cd_year
            meta.sources["year"] = "file_date"

    if meta.sources.get("venue_short") != "manual" and meta.venue:
        meta.venue_short = derive_venue_short(meta.venue)
    if existing:
        meta.keep_manual(existing)
    return meta


async def metadata_from_document(
    row: sqlite3.Row,
    parsed: dict,
    llm_settings: LLMSettings,
    llm_client: LLMClient,
    *,
    pdf_path: Path | None = None,
    online_metadata: bool = False,
    llm_metadata: bool = False,
    parsing: bool = False,
) -> EnrichedMetadata:
    current = EnrichedMetadata.from_row(row)
    if parsing:
        # Prefer the document over a temporary filename, retaining imported IDs
        # and any manual or previously enriched fields on reparse.
        if current.sources.get("title") not in ("manual", "lookup", "llm", "zotero"):
            current.title = ""
    page1_raw_text = parsed.get("page1_raw_text") or ""
    pdf_meta = dict(parsed.get("pdf_metadata") or {})
    if not page1_raw_text and pdf_path is not None and pdf_path.is_file():
        try:
            raw_p1, raw_meta = await asyncio.to_thread(extract_page1_raw_text, pdf_path)
            if raw_p1:
                page1_raw_text = raw_p1
            for k, v in raw_meta.items():
                if v and not pdf_meta.get(k):
                    pdf_meta[k] = v
        except Exception:
            pass

    fallback = Path(row["pdf_filename"] or row["title"]).stem.replace("_", " ").strip() or row["title"]
    return await enrich_paper_metadata(
        front_matter=parsed.get("front_matter_text", ""),
        blocks=parsed.get("blocks", []),
        pdf_meta=pdf_meta,
        fallback_title=fallback,
        llm_settings=llm_settings,
        llm_client=llm_client,
        page1_raw_text=page1_raw_text,
        pdf_filename=row["pdf_filename"] or "",
        existing=current,
        online_metadata=online_metadata,
        llm_metadata=llm_metadata,
    )
