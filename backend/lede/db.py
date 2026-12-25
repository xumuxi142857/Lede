from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    authors_json TEXT NOT NULL DEFAULT '[]',
    first_author TEXT NOT NULL DEFAULT '',
    second_author TEXT NOT NULL DEFAULT '',
    venue TEXT NOT NULL DEFAULT '',
    venue_short TEXT NOT NULL DEFAULT '',
    year INTEGER,
    doi TEXT NOT NULL DEFAULT '',
    arxiv_id TEXT NOT NULL DEFAULT '',
    abstract TEXT NOT NULL DEFAULT '',
    meta_sources_json TEXT NOT NULL DEFAULT '{}',
    one_liner TEXT NOT NULL DEFAULT '',
    card_json TEXT NOT NULL DEFAULT '{}',
    reading_status TEXT NOT NULL DEFAULT 'unread'
        CHECK (reading_status IN ('unread', 'reading', 'done')),
    starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
    star_level INTEGER NOT NULL DEFAULT 0 CHECK (star_level BETWEEN 0 AND 3),
    parse_status TEXT NOT NULL DEFAULT 'queued'
        CHECK (parse_status IN ('queued', 'downloading_model', 'parsing', 'extracting_meta', 'ready', 'failed')),
    parse_progress INTEGER NOT NULL DEFAULT 0,
    parse_error_code TEXT NOT NULL DEFAULT '',
    parse_error TEXT NOT NULL DEFAULT '',
    page_count INTEGER NOT NULL DEFAULT 0,
    pdf_filename TEXT NOT NULL DEFAULT '',
    pdf_sha256 TEXT NOT NULL DEFAULT '',
    last_block_id TEXT NOT NULL DEFAULT '',
    last_read_excerpt TEXT NOT NULL DEFAULT '',
    scroll_ratio REAL NOT NULL DEFAULT 0.0,
    note_md TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT '',
    is_sample INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT REFERENCES collections(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    color TEXT NOT NULL DEFAULT '',
    note_md TEXT NOT NULL DEFAULT '',
    matrix_config_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_collections (
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    PRIMARY KEY (paper_id, collection_id)
);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS paper_tags (
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (paper_id, tag_id)
);

CREATE TABLE IF NOT EXISTS highlights (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL,
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    quote TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'amber'
        CHECK (color IN ('amber', 'sage', 'slate', 'rose')),
    style TEXT NOT NULL DEFAULT 'highlight' CHECK (style IN ('highlight', 'underline', 'wavy')),
    comment TEXT NOT NULL DEFAULT '',
    card_field TEXT NOT NULL DEFAULT ''
        CHECK (card_field IN ('', 'problem', 'method', 'benchmarks', 'findings', 'limitations')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_highlights_paper ON highlights(paper_id, block_id);

CREATE TABLE IF NOT EXISTS vocab_entries (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL,
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    term TEXT NOT NULL,
    lemma TEXT NOT NULL DEFAULT '',
    phonetic TEXT NOT NULL DEFAULT '',
    pos TEXT NOT NULL DEFAULT '',
    meaning TEXT NOT NULL,
    source_sentence TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'word' CHECK (kind IN ('word', 'expression')),
    note TEXT NOT NULL DEFAULT '',
    mastery TEXT NOT NULL DEFAULT 'new' CHECK (mastery IN ('new', 'learning', 'known')),
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vocab_paper ON vocab_entries(paper_id, block_id);
CREATE INDEX IF NOT EXISTS idx_vocab_created ON vocab_entries(created_at DESC);

CREATE TABLE IF NOT EXISTS pinned_translations (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    block_id TEXT NOT NULL,
    start_offset INTEGER NOT NULL,
    end_offset INTEGER NOT NULL,
    source_text TEXT NOT NULL,
    translation TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    collapsed INTEGER NOT NULL DEFAULT 0 CHECK (collapsed IN (0, 1)),
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pinned_paper ON pinned_translations(paper_id, block_id);

CREATE TABLE IF NOT EXISTS translation_cache (
    cache_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('word', 'selection')),
    target_lang TEXT NOT NULL,
    source_text TEXT NOT NULL,
    context_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
    paper_id UNINDEXED,
    title,
    authors,
    venue,
    one_liner,
    note_md,
    annotations_text,
    body_text,
    tokenize='unicode61'
);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


EMPTY_CARD: dict[str, str] = {
    "role": "",
    "problem": "",
    "method": "",
    "benchmarks": "",
    "findings": "",
    "limitations": "",
}
_VALID_ROLES = {"", "motivation", "baseline", "method", "dataset", "survey", "related"}


def parse_paper_card(raw: str | None) -> dict[str, str]:
    card = dict(EMPTY_CARD)
    if not raw:
        return card
    try:
        data = json.loads(raw)
    except Exception:
        return card
    if not isinstance(data, dict):
        return card
    role = str(data.get("role") or "").strip()
    card["role"] = role if role in _VALID_ROLES else ""
    for key in ("problem", "method", "benchmarks", "findings", "limitations"):
        val = data.get(key)
        if isinstance(val, str):
            card[key] = val.strip()[:2000]
    return card


def parse_matrix_config(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    out: dict = {}
    cols = data.get("columns")
    if isinstance(cols, list) and all(isinstance(c, str) and c for c in cols):
        out["columns"] = cols[:16]
    view = data.get("default_view")
    if view in ("list", "matrix"):
        out["default_view"] = view
    return out


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path

    def open_connection(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.path), timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=5000")
        return conn

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = self.open_connection()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_schema(self) -> None:
        with self.connect() as conn:
            conn.executescript(SCHEMA_SQL)
            # Keep column additions and data migrations (including legacy stars) atomic.
            conn.execute("BEGIN IMMEDIATE")
            vocab_fields = {r[1] for r in conn.execute("PRAGMA table_info(vocab_entries)")}
            if "kind" not in vocab_fields:
                conn.execute(
                    "ALTER TABLE vocab_entries ADD COLUMN kind TEXT NOT NULL DEFAULT 'word' "
                    "CHECK (kind IN ('word', 'expression'))"
                )
            if "note" not in vocab_fields:
                conn.execute("ALTER TABLE vocab_entries ADD COLUMN note TEXT NOT NULL DEFAULT ''")
            hl_fields = {r[1] for r in conn.execute("PRAGMA table_info(highlights)")}
            if "style" not in hl_fields:
                conn.execute(
                    "ALTER TABLE highlights ADD COLUMN style TEXT NOT NULL DEFAULT 'highlight' "
                    "CHECK (style IN ('highlight', 'underline', 'wavy'))"
                )
            if "card_field" not in hl_fields:
                conn.execute(
                    "ALTER TABLE highlights ADD COLUMN card_field TEXT NOT NULL DEFAULT '' "
                    "CHECK (card_field IN ('', 'problem', 'method', 'benchmarks', 'findings', 'limitations'))"
                )
            if "mastery" not in vocab_fields:
                conn.execute(
                    "ALTER TABLE vocab_entries ADD COLUMN mastery TEXT NOT NULL DEFAULT 'new' "
                    "CHECK (mastery IN ('new', 'learning', 'known'))"
                )
            # Non-destructive incremental column migrations for v0.1/v0.2 databases.
            paper_cols = {r["name"] for r in conn.execute("PRAGMA table_info(papers)").fetchall()}
            if "star_level" not in paper_cols:
                conn.execute(
                    "ALTER TABLE papers ADD COLUMN star_level INTEGER NOT NULL DEFAULT 0 "
                    "CHECK (star_level BETWEEN 0 AND 3)"
                )
                conn.execute("UPDATE papers SET star_level = 1 WHERE starred = 1")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_stars ON papers(star_level DESC, created_at DESC, id DESC)")
            if "pdf_sha256" not in paper_cols:
                conn.execute("ALTER TABLE papers ADD COLUMN pdf_sha256 TEXT NOT NULL DEFAULT ''")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_sha256 ON papers(pdf_sha256)")

            for field in ("online_metadata", "llm_metadata"):
                if field not in paper_cols:
                    conn.execute(f"ALTER TABLE papers ADD COLUMN {field} INTEGER NOT NULL DEFAULT 0")
            if "last_read_excerpt" not in paper_cols:
                conn.execute("ALTER TABLE papers ADD COLUMN last_read_excerpt TEXT NOT NULL DEFAULT ''")
            if "last_read_at" not in paper_cols:
                conn.execute("ALTER TABLE papers ADD COLUMN last_read_at TEXT NOT NULL DEFAULT ''")
                conn.execute("UPDATE papers SET last_read_at=updated_at WHERE last_block_id <> '' OR scroll_ratio > 0")
            if "card_json" not in paper_cols:
                conn.execute("ALTER TABLE papers ADD COLUMN card_json TEXT NOT NULL DEFAULT '{}'")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_last_read ON papers(last_read_at DESC)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_created ON papers(created_at DESC, id DESC)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_parse ON papers(parse_status)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_library ON papers(reading_status, starred, parse_status, online_metadata, llm_metadata)")

            col_cols = {r["name"] for r in conn.execute("PRAGMA table_info(collections)").fetchall()}
            if "color" not in col_cols:
                conn.execute("ALTER TABLE collections ADD COLUMN color TEXT NOT NULL DEFAULT ''")
            if "note_md" not in col_cols:
                conn.execute("ALTER TABLE collections ADD COLUMN note_md TEXT NOT NULL DEFAULT ''")
            if "matrix_config_json" not in col_cols:
                conn.execute("ALTER TABLE collections ADD COLUMN matrix_config_json TEXT NOT NULL DEFAULT '{}'")

            conn.execute(
                "INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('version', '4')"
            )

    def recover_stranded_jobs(self) -> int:
        now = utc_now()
        with self.connect() as conn:
            cur = conn.execute(
                """
                UPDATE papers
                SET parse_status = 'queued', parse_progress = 0,
                    parse_error_code = '', parse_error = '',
                    updated_at = ?
                WHERE parse_status IN ('queued', 'downloading_model', 'parsing', 'extracting_meta')
                """,
                (now,),
            )
            return cur.rowcount


def sync_paper_fts(conn: sqlite3.Connection, paper_id: str) -> None:
    conn.execute("DELETE FROM papers_fts WHERE paper_id = ?", (paper_id,))
    row = conn.execute(
        """
        SELECT id, title, authors_json, venue, venue_short, one_liner, card_json, note_md, body_text
        FROM papers WHERE id = ?
        """,
        (paper_id,),
    ).fetchone()
    if row is None:
        return
    try:
        authors_list = json.loads(row["authors_json"] or "[]")
        authors_str = ", ".join(str(a) for a in authors_list)
    except Exception:
        authors_str = ""
    venue_str = f"{row['venue']} {row['venue_short']}".strip()
    card = parse_paper_card(row["card_json"])
    card_parts = [card[k] for k in ("problem", "method", "benchmarks", "findings", "limitations") if card[k]]
    liner_and_card = "\n".join(p for p in [row["one_liner"] or "", *card_parts] if p)
    ann_rows = conn.execute(
        "SELECT quote, comment FROM highlights WHERE paper_id = ?", (paper_id,)
    ).fetchall()
    annotations_text = "\n".join(
        f"{r['quote']} {r['comment']}".strip() for r in ann_rows
    )
    conn.execute(
        """
        INSERT INTO papers_fts(
            paper_id, title, authors, venue, one_liner, note_md, annotations_text, body_text
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            paper_id,
            row["title"] or "",
            authors_str,
            venue_str,
            liner_and_card,
            row["note_md"] or "",
            annotations_text,
            row["body_text"] or "",
        ),
    )


def delete_paper_fts(conn: sqlite3.Connection, paper_id: str) -> None:
    conn.execute("DELETE FROM papers_fts WHERE paper_id = ?", (paper_id,))


def get_descendant_collection_ids(
    conn: sqlite3.Connection, root_id: str
) -> list[str]:
    rows = conn.execute("SELECT id, parent_id FROM collections").fetchall()
    children_map: dict[str | None, list[str]] = {}
    for r in rows:
        children_map.setdefault(r["parent_id"], []).append(r["id"])
    result: list[str] = []
    stack = [root_id]
    seen: set[str] = set()
    while stack:
        cid = stack.pop()
        if cid in seen:
            continue
        seen.add(cid)
        result.append(cid)
        stack.extend(children_map.get(cid, []))
    return result
