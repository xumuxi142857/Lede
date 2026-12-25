"""Allowlisted projections between portable records and one local PDF library."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime

from pydantic import Field

from ..db import sync_paper_fts, utc_now
from ..models import HighlightCreateRequest, VocabCreateRequest, VocabLevel
from .github_store import SyncError, encode

GROUPS = ("vocab", "highlights", "notes", "progress", "status")
TABLES = {"vocab": "vocab_entries", "highlights": "highlights"}
ANCHOR = ("block_id", "start_offset", "end_offset")
FIELDS = {
    "vocab": (*ANCHOR, "term", "lemma", "phonetic", "pos", "meaning", "source_sentence",
              "kind", "note", "mastery", "created_at"),
    "highlights": (*ANCHOR, "quote", "color", "style", "comment", "card_field", "created_at"),
    "notes": ("note_md",),
    "card": ("one_liner", "card_json"),
    "progress": ("last_block_id", "last_read_excerpt", "scroll_ratio", "last_read_at"),
    "status": ("reading_status",),
    "stars": ("star_level",),
    "tags": ("names",),
    "shelves": ("paths",),
}
DEFAULTS = {
    "notes": {"note_md": ""},
    "card": {"one_liner": "", "card_json": "{}"},
    "progress": {"last_block_id": "", "last_read_excerpt": "", "scroll_ratio": 0.0, "last_read_at": ""},
    "status": {"reading_status": "unread"},
    "stars": {"star_level": 0},
}


def group(kind):
    if kind in ("stars", "tags"):
        return "status"
    if kind == "card":
        return "notes"
    return kind


class Word(VocabCreateRequest):
    note: str = Field(max_length=4000)
    mastery: VocabLevel
    created_at: str


class Mark(HighlightCreateRequest):
    created_at: str


def validate_record(key, value, category):
    digest, kind, identity = key.split(":")
    if (not re.fullmatch("[0-9a-f]{64}", digest) or kind not in FIELDS or group(kind) != category
            or (kind in TABLES and not re.fullmatch("[0-9a-f]{64}", identity))
            or (kind not in TABLES and identity)):
        raise SyncError("invalid")
    if value is None:
        return
    if not isinstance(value, dict):
        raise SyncError("invalid")
    allowed_keys = set(FIELDS[kind])
    # Accept legacy highlight records written before card_field was added.
    if kind == "highlights" and "card_field" not in value:
        if value.keys() != (allowed_keys - {"card_field"}):
            raise SyncError("invalid")
    elif value.keys() != allowed_keys:
        raise SyncError("invalid")
    if kind == "shelves":
        paths = value["paths"]
        if not isinstance(paths, list) or len(paths) > 500:
            raise SyncError("invalid")
        for path in paths:
            if (not isinstance(path, list) or not 1 <= len(path) <= 64
                    or not all(isinstance(name, str) and 0 < len(name) <= 120 for name in path)):
                raise SyncError("invalid")
    elif kind in TABLES:
        if kind == "vocab":
            Word.model_validate({**value, "paper_id": "local"}, strict=True)
        else:
            Mark.model_validate(value, strict=True)
        datetime.fromisoformat(value["created_at"])
        if not 0 <= value["start_offset"] < value["end_offset"] <= 10_000_000:
            raise SyncError("invalid")
    elif kind == "progress":
        if (not isinstance(value["last_block_id"], str) or len(value["last_block_id"]) > 80
                or not isinstance(value["last_read_excerpt"], str) or len(value["last_read_excerpt"]) > 400
                or not 0 <= value["scroll_ratio"] <= 1):
            raise SyncError("invalid")
        if value["last_read_at"]:
            datetime.fromisoformat(value["last_read_at"])
    elif kind == "status" and value["reading_status"] not in ("unread", "reading", "done"):
        raise SyncError("invalid")
    elif kind == "stars" and (type(value["star_level"]) is not int or value["star_level"] not in range(4)):
        raise SyncError("invalid")
    elif kind == "tags":
        names = value["names"]
        if (not isinstance(names, list) or len(names) > 100
                or not all(isinstance(n, str) and 0 < len(n.strip()) <= 60 for n in names)):
            raise SyncError("invalid")
    elif kind == "notes" and (not isinstance(value["note_md"], str) or len(value["note_md"]) > 500_000):
        raise SyncError("invalid")
    elif kind == "card":
        if (not isinstance(value["one_liner"], str) or len(value["one_liner"]) > 600
                or not isinstance(value["card_json"], str) or len(value["card_json"]) > 20_000):
            raise SyncError("invalid")
        try:
            parsed_card = json.loads(value["card_json"])
            if not isinstance(parsed_card, dict):
                raise ValueError()
        except ValueError:
            raise SyncError("invalid") from None


def utf16len(text):
    return len(text.encode("utf-16-le")) // 2


def locate(blocks, value):
    """Reader offsets are JS UTF-16 units. Never guess between repeated matches."""
    quote = (value.get("quote") or value.get("term") or "").strip()
    if not quote:
        return None
    block, start, end = (value[k] for k in ANCHOR)
    source = blocks.get(block, "").encode("utf-16-le")
    selected = source[2 * start:2 * end].decode("utf-16-le", errors="replace").strip()
    if selected.casefold() == quote.casefold():
        return value
    sentence = value.get("source_sentence", "")
    matches = []
    pattern = re.compile(re.escape(quote), re.IGNORECASE)
    for bid, text in blocks.items():
        if sentence and quote.casefold() in sentence.casefold() and sentence not in text:
            continue
        for match in pattern.finditer(text):
            left = utf16len(text[:match.start()])
            candidate = {**value, "block_id": bid, "start_offset": left,
                         "end_offset": left + utf16len(match.group())}
            matches.append(candidate)
            if len(matches) > 1:
                return None
    return matches[0] if matches else None


def shelf_paths(conn):
    collections = {row["id"]: row for row in conn.execute("SELECT id,name,parent_id FROM collections")}
    result = {}
    for row in conn.execute("SELECT paper_id, collection_id FROM paper_collections"):
        parent, path = row["collection_id"], []
        while parent in collections and len(path) <= 64:
            path.insert(0, collections[parent]["name"])
            parent = collections[parent]["parent_id"]
        if path:
            result.setdefault(row["paper_id"], []).append(path)
    return result


def apply_shelves(conn, pid, paths):
    conn.execute("DELETE FROM paper_collections WHERE paper_id=?", (pid,))
    for path in paths:
        parent = None
        for name in path:
            row = conn.execute("SELECT id FROM collections WHERE name=? AND parent_id IS ? LIMIT 1",
                               (name, parent)).fetchone()
            if row:
                parent = row["id"]
            else:
                cid = "c_" + uuid.uuid4().hex[:10]
                conn.execute("INSERT INTO collections(id,name,parent_id,created_at) VALUES(?,?,?,?)",
                             (cid, name, parent, utc_now()))
                parent = cid
        conn.execute("INSERT OR IGNORE INTO paper_collections(paper_id,collection_id) VALUES(?,?)", (pid, parent))


def paper_tags_map(conn):
    result: dict[str, list[str]] = {}
    for row in conn.execute(
        "SELECT pt.paper_id, t.name FROM paper_tags pt JOIN tags t ON t.id = pt.tag_id ORDER BY t.name COLLATE NOCASE"
    ):
        result.setdefault(row["paper_id"], []).append(row["name"])
    return result


def apply_tags(conn, pid, names):
    conn.execute("DELETE FROM paper_tags WHERE paper_id=?", (pid,))
    for raw in names:
        name = " ".join(raw.strip().lstrip("#").split())[:60]
        if not name:
            continue
        row = conn.execute("SELECT id FROM tags WHERE name=? LIMIT 1", (name,)).fetchone()
        if row:
            tid = row["id"]
        else:
            tid = "t_" + uuid.uuid4().hex[:8]
            conn.execute("INSERT INTO tags(id,name) VALUES(?,?)", (tid, name))
        conn.execute("INSERT OR IGNORE INTO paper_tags(paper_id,tag_id) VALUES(?,?)", (pid, tid))
    conn.execute("DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM paper_tags)")


class Library:
    def __init__(self, cfg, conn, state, groups, scope=None):
        self.cfg, self.conn = cfg, conn
        self.ids = state.setdefault("ids", {})
        self.blocks = {}
        self.reindex = set()
        self.papers = {}
        by_id = {}
        self.values = {}
        paths = shelf_paths(conn) if "shelves" in groups else {}
        tags_by_paper = paper_tags_map(conn) if "status" in groups else {}
        columns = [column for fields in DEFAULTS.values() for column in fields]
        for row in conn.execute("SELECT id,title,pdf_sha256," + ",".join(columns) +
                                " FROM papers WHERE parse_status='ready' AND is_sample=0 ORDER BY created_at"):
            digest = row["pdf_sha256"]
            if scope is not None and digest not in scope:
                continue
            if not re.fullmatch("[0-9a-f]{64}", digest) or digest in self.papers:
                continue
            self.papers[digest] = row
            by_id[row["id"]] = digest
            if row["id"] in paths:
                self.values[digest + ":shelves:"] = {"paths": sorted(paths[row["id"]])}
            if row["id"] in tags_by_paper:
                self.values[digest + ":tags:"] = {"names": sorted(dict.fromkeys(tags_by_paper[row["id"]]))}
            for kind, default in DEFAULTS.items():
                if group(kind) in groups:
                    value = {f: row[f] for f in FIELDS[kind]}
                    if value != default:
                        self.values[digest + ":" + kind + ":"] = value
        existing = {v: k for k, v in self.ids.items()}
        for kind, table in TABLES.items():
            if kind not in groups:
                continue
            for row in conn.execute(f"SELECT * FROM {table} ORDER BY rowid"):
                digest = by_id.get(row["paper_id"])
                if not digest:
                    continue
                prefix = digest + ":" + kind + ":"
                key = existing.get(row["id"], "")
                if not key.startswith(prefix):
                    # Two independent imports use different local UUIDs.
                    anchor = [row[f] for f in ANCHOR]
                    key = prefix + hashlib.sha256(encode(anchor)).hexdigest()
                    if key in self.values:
                        key = prefix + hashlib.sha256(encode([*anchor, row["id"]])).hexdigest()
                self.ids[key] = row["id"]
                self.values[key] = {f: row[f] for f in FIELDS[kind]}

    def block_map(self, paper_id):
        if paper_id not in self.blocks:
            path = self.cfg.paper_dir(paper_id) / "blocks.json"
            blocks = json.loads(path.read_text("utf-8"))["blocks"] if path.is_file() else []
            self.blocks[paper_id] = {
                block["id"]: (block.get("caption") if block.get("type") == "asset" else block.get("text")) or ""
                for block in blocks
            }
        return self.blocks[paper_id]

    def localize(self, key, value):
        if not value:
            return value
        digest, kind, _ = key.split(":")
        if kind not in TABLES and kind != "progress":
            return value
        blocks = self.block_map(self.papers[digest]["id"])
        if kind == "progress":
            excerpt = value["last_read_excerpt"]
            if value["last_block_id"] not in blocks:
                matches = [bid for bid, text in blocks.items() if excerpt and excerpt in text]
                return {**value, "last_block_id": matches[0] if len(matches) == 1 else ""}
            return value
        return locate(blocks, value)

    def apply(self, key, value):
        digest, kind, _ = key.split(":")
        pid = self.papers[digest]["id"]
        if kind == "shelves":
            apply_shelves(self.conn, pid, value["paths"] if value else [])
        elif kind == "tags":
            apply_tags(self.conn, pid, value["names"] if value else [])
        elif kind in TABLES:
            table = TABLES[kind]
            row_id = self.ids.get(key)
            if value is None:
                self.conn.execute(f"DELETE FROM {table} WHERE id=? AND paper_id=?", (row_id, pid))
                self.ids.pop(key, None)
            else:
                fields = list(FIELDS[kind])
                data = [value.get(f, "" if f == "card_field" else None) for f in fields]
                if kind == "highlights":
                    fields.append("updated_at")
                    data.append(utc_now())
                if key in self.values:
                    updates = ",".join(f + "=?" for f in fields)
                    self.conn.execute(f"UPDATE {table} SET {updates} WHERE id=? AND paper_id=?",
                                      (*data, row_id, pid))
                else:
                    row_id = ("h_" if kind == "highlights" else "v_") + uuid.uuid4().hex[:12]
                    self.ids[key] = row_id
                    placeholders = ",".join("?" for _ in fields)
                    self.conn.execute(f"INSERT INTO {table}(id,paper_id,{','.join(fields)}) "
                                      f"VALUES(?,?,{placeholders})", (row_id, pid, *data))
        else:
            data = dict(value or DEFAULTS[kind])
            if kind == "stars":
                data["starred"] = int(data["star_level"] > 0)
            data["updated_at"] = utc_now()
            updates = ",".join(f + "=?" for f in data)
            self.conn.execute("UPDATE papers SET " + updates + " WHERE id=?", (*data.values(), pid))
        if kind in ("notes", "card", "highlights"):
            self.reindex.add(pid)
        if value is None:
            self.values.pop(key, None)
        else:
            self.values[key] = value

    def finish(self):
        for pid in self.reindex:
            sync_paper_fts(self.conn, pid)
