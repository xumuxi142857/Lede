"""Merge immutable per-device deltas using a vector clock per logical record."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime

from ..db import utc_now
from .github_store import MAX_BATCH, PATH, SyncError, encode
from .sync_records import ANCHOR, GROUPS, TABLES, Library, group, validate_record


def load_state(conn, repo_id):
    conn.execute("CREATE TABLE IF NOT EXISTS github_sync(repo INTEGER PRIMARY KEY, state TEXT NOT NULL)")
    row = conn.execute("SELECT state FROM github_sync WHERE repo=?", (repo_id,)).fetchone()
    if row:
        return json.loads(row[0])
    return empty_state()


def empty_state():
    return {"seen": {}, "heads": {}, "base": {}, "devices": {}, "pending": {}, "papers": {},
            "conflicts": [], "waiting": 0, "undo": []}


def save_state(conn, repo_id, state):
    conn.execute("INSERT OR REPLACE INTO github_sync(repo,state) VALUES (?,?)",
                 (repo_id, encode(state).decode()))


def dominates(a, b):
    return all(a["clock"].get(d, 0) >= n for d, n in b["clock"].items())


def incorporate(state, event):
    key = event["key"]
    heads = state["heads"].get(key, [])
    if any(dominates(h, event) for h in heads):
        return
    state["heads"][key] = [h for h in heads if not dominates(event, h)] + [event]


def receive(state, path, sha, data):
    device, category = PATH.fullmatch(path).groups()
    if data["version"] != 1 or not isinstance(data["name"], str) or len(data["name"]) > 48:
        raise SyncError("invalid")
    if not isinstance(data["changes"], list) or (category == "device" and data["changes"]):
        raise SyncError("invalid")
    datetime.fromisoformat(data["at"])
    for event in data["changes"]:
        if set(event) != {"key", "clock", "at", "value", "device"} or event["device"] != device:
            raise SyncError("invalid")
        datetime.fromisoformat(event["at"])
        clock = event["clock"]
        if not isinstance(clock, dict) or device not in clock or len(clock) > 500:
            raise SyncError("invalid")
        for d, count in clock.items():
            if not re.fullmatch("[0-9a-f]{32}", d) or type(count) is not int or not 0 < count < 2**53:
                raise SyncError("invalid")
        validate_record(event["key"], event["value"], category)
        incorporate(state, event)
    if data["at"] >= state["devices"].get(device, {}).get("at", ""):
        state["devices"][device] = {"name": data["name"], "at": data["at"]}
    state["seen"][path] = sha


def outgoing(state, config):
    for category in config["groups"]:
        changes = [e for k, e in state["pending"].items() if group(k.split(":")[1]) == category]
        # A replacement Token gets a fresh device ID. Keep the original event
        # authorship when resuming that computer's unacknowledged queue.
        scope = config.get("scope")
        if scope is not None:
            changes = [e for e in changes if e["key"].split(":")[0] in scope]
            changes.sort(key=lambda e: (e["device"], e["key"].split(":")[0]))
        else:
            changes.sort(key=lambda e: e["device"])
        while changes:
            batch, size = [], 0
            author = changes[0]["device"]
            for event in changes:
                if scope is not None and event["key"][:64] != changes[0]["key"][:64]:
                    break
                if event["device"] != author:
                    break
                length = len(encode(event)) + 1
                if length + size > MAX_BATCH - 1024:
                    if not batch:
                        raise SyncError("limit")
                    break
                batch.append(event)
                size += length
            raw = encode({"version": 1, "name": config["name"], "at": max(e["at"] for e in batch),
                          "changes": batch})
            # Same content = same path, even if the server committed just before a timeout.
            filename = hashlib.sha256(raw).hexdigest()[:32]
            yield f"lede/v1/{author}/{category}/{filename}.json", raw, batch
            changes = changes[len(batch):]


def signature(value):
    return hashlib.sha256(encode(value)).hexdigest() if value is not None else None


def comparable(value):
    if value is None:
        return None
    return {k: v for k, v in value.items() if k not in ("created_at", *ANCHOR)}


def choose(heads, kind):
    if kind == "progress":
        return max(heads, key=lambda h: ((h["value"] or {}).get("last_read_at", ""), h["at"], h["device"]))
    if kind in ("stars", "status"):
        def rank(h):
            value = h["value"] or {}
            return value.get("star_level", {"unread": 0, "reading": 1, "done": 2}.get(value.get("reading_status"), 0))
        if all(sum(h["clock"].values()) == 1 for h in heads):
            return max(heads, key=lambda h: (rank(h), h["device"]))
        return max(heads, key=lambda h: (h["at"], h["device"]))
    if all(comparable(h["value"]) == comparable(heads[0]["value"]) for h in heads):
        return min(heads, key=lambda h: (h["at"], h["device"]))
    return None


def emit(state, device, key, value, parents):
    validate_record(key, value, group(key.split(":")[1]))
    clock = {}
    for head in parents:
        for d, n in head["clock"].items():
            clock[d] = max(n, clock.get(d, 0))
    clock[device] = clock.get(device, 0) + 1
    event = {"key": key, "value": value, "at": utc_now(), "device": device, "clock": clock}
    incorporate(state, event)
    state["pending"][key] = event


def capture(state, library, config):
    """Diff against what this computer actually saw BEFORE incorporating incoming changes."""
    base = state["base"]
    device = config["device"]
    for key in sorted(library.values.keys() | base.keys()):
        digest, kind, _ = key.split(":")
        if digest not in library.papers or group(kind) not in config["groups"]:
            continue
        value = library.values.get(key)
        if signature(value) == base.get(key):
            continue
        if value is None and state["papers"].get(digest, {}).get(group(kind)) != library.papers[digest]["id"]:
            # Removing a PDF, or importing it again with an empty local ID, isn't a deletion.
            base.pop(key, None)
            continue
        heads = state["heads"].get(key, [])
        if heads and choose(heads, kind) is None:
            # Editing this copy cannot implicitly dismiss another device's conflicting draft.
            heads = [h for h in heads if h["device"] == device or signature(h["value"]) == base.get(key)]
        emit(state, device, key, value, heads)
        base[key] = signature(value)


def conflict(key, library, heads, devices):
    digest, kind, _ = key.split(":")
    options = []
    for head in sorted(heads, key=lambda h: h["device"]):
        val = head["value"]
        options.append({"id": signature(head), "name": devices.get(head["device"], {}).get("name", "?"),
                        "at": head["at"], "value": val})
    return {"key": key, "title": library.papers[digest]["title"], "kind": kind, "options": options}


def align_first_import(library, state, incoming):
    """Join an independently saved selection even if the parsers used different block IDs."""
    anchors = {}
    for key, value in library.values.items():
        digest, kind, _ = key.split(":")
        if kind in TABLES and key not in state["heads"]:
            anchors[(digest, kind, *(value[f] for f in ANCHOR))] = key
    if not anchors:
        return
    for path, _, data in incoming:
        category = PATH.fullmatch(path)[2]
        if category not in TABLES:
            continue
        for change in data["changes"]:
            key, value = change["key"], change["value"]
            validate_record(key, value, category)
            digest, kind, _ = key.split(":")
            if not value or digest not in library.papers or key in library.values or key in state["heads"]:
                continue
            mapped = library.localize(key, value)
            if mapped:
                old = anchors.pop((digest, kind, *(mapped[f] for f in ANCHOR)), None)
                if old and old in library.values:
                    library.ids[key] = library.ids.pop(old)
                    local = library.values.pop(old)
                    library.values[key] = local


def merge(cfg, conn, state, config, incoming, resolution=None):
    groups = config["groups"]
    library = Library(cfg, conn, state, groups, config.get("scope"))
    align_first_import(library, state, incoming)
    capture(state, library, config)
    for path, sha, data in incoming:
        receive(state, path, sha, data)
    state["devices"][config["device"]] = {"name": config["name"], "at": utc_now()}
    if resolution:
        key, selected, options = resolution
        heads = state["heads"].get(key, [])
        if (set(options) != {signature(h) for h in heads} or selected not in options
                or group(key.split(":")[1]) not in groups or key.split(":")[0] not in library.papers):
            raise SyncError("stale")
        picked = next(h for h in heads if signature(h) == selected)
        emit(state, config["device"], key, picked["value"], heads)

    undo = []
    conflicts = []
    waiting = 0
    for key, heads in state["heads"].items():
        digest, kind, _ = key.split(":")
        if group(kind) not in groups:
            continue
        if "scope" in config and digest not in config["scope"]:
            continue
        if digest not in library.papers:
            waiting += int(any(h["value"] is not None for h in heads))
            continue
        head = choose(heads, kind)
        if head is None:
            conflicts.append(conflict(key, library, heads, state["devices"]))
            continue
        before = library.values.get(key)
        target = head["value"]
        if before != target:
            local = library.localize(key, target)
            if target and local is None:
                waiting += 1
                continue
            if local != before:
                undo.append({"key": key, "old": before, "new": signature(local),
                             "pid": library.papers[digest]["id"]})
                library.apply(key, local)
        state["base"][key] = signature(library.values.get(key))
    for digest, paper in library.papers.items():
        state["papers"].setdefault(digest, {}).update(dict.fromkeys(groups, paper["id"]))
    library.finish()
    if undo:
        snapshot = {"id": uuid.uuid4().hex, "at": utc_now(), "changes": undo}
        state["undo"] = [snapshot, *state["undo"][:4]]
    state.update(conflicts=conflicts, waiting=waiting)
    return len(undo)


def undo_last(cfg, conn, state, snapshot_id):
    if not state["undo"] or state["undo"][0]["id"] != snapshot_id:
        raise SyncError("stale")
    library = Library(cfg, conn, state, (*GROUPS, "shelves"))
    items = state["undo"].pop(0)["changes"]
    for item in items:
        key = item["key"]
        row = library.papers.get(key.split(":")[0])
        if not row or row["id"] != item["pid"] or signature(library.values.get(key)) != item["new"]:
            raise SyncError("stale")
        library.apply(key, item["old"])
    library.finish()
    # Keep the former baseline. The next explicit sync records the undo as a new edit.
    return len(items)
