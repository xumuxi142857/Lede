"""Coordinate local commits, immutable uploads, retries and OS credentials."""
from __future__ import annotations

import json
import threading
import uuid

import httpx

from ..db import utc_now
from .cloud_papers import backfill
from .github_store import PATH, GitHub, SyncError, blob_sha, credentials, encode, repository
from .sync_merge import capture, load_state, merge, outgoing, save_state, undo_last
from .sync_records import GROUPS, Library


def preferences(payload):
    groups = payload.get("groups")
    auto = payload.get("auto")
    if not isinstance(groups, list) or not groups or not set(groups) <= set(GROUPS) or type(auto) is not bool:
        raise SyncError("groups")
    return {"groups": sorted(set(groups)), "auto": auto}


class GitHubSync:
    def __init__(self, cfg, db, transport=None):
        self.cfg = cfg
        self.db = db
        self.path = cfg.data_dir / "github-sync.json"
        self.lock = threading.Lock()
        self.transport = transport
        self.revision = 0
        self.config = {}
        if self.path.is_file():
            try:
                data = json.loads(self.path.read_text("utf-8"))
                if isinstance(data, dict) and all(field in data for field in ("device", "name", "repo_id", "repo")):
                    preferences(data)
                    self.config = data
            except (OSError, TypeError, ValueError, SyncError):
                # A damaged connection profile must never prevent offline reading.
                pass

    def save(self, config):
        if config:
            tmp = self.path.with_suffix(".tmp")
            tmp.write_bytes(encode(config))
            tmp.replace(self.path)
        else:
            self.path.unlink(missing_ok=True)
        self.config = config

    def status(self):
        config = self.config
        result = {"connected": bool(config), "busy": self.lock.locked(), "revision": self.revision,
                  "groups": list(GROUPS), "auto": True, "conflicts": [], "devices": []}
        if not config:
            return result
        result.update({k: config.get(k) for k in ("repo", "name", "auto", "groups", "last", "error", "sent", "received")})
        with self.db.connect() as conn:
            state = load_state(conn, config["repo_id"])
        result.update(
            conflicts=[c for c in state["conflicts"] if c["kind"] in config["groups"]],
            waiting=state["waiting"],
            pending=len(state["pending"]),
            devices=[d for key, d in state["devices"].items() if key != config["device"]],
        )
        if state["undo"]:
            snapshot = state["undo"][0]
            result["undo"] = {"at": snapshot["at"], "id": snapshot["id"], "count": len(snapshot["changes"])}
        return result

    def client(self, exiting=False):
        return httpx.Client(transport=self.transport, timeout=1.5 if exiting else 12.0)

    def connect(self, payload):
        if self.config:
            raise SyncError("busy")
        repo = repository(payload["repo"])
        token = payload["token"].strip()
        name = payload["name"].strip()
        if not name or len(name) > 48 or "github_pat_" in name or "github_pat_" in repo:
            raise SyncError("name")
        device = uuid.uuid4().hex
        config = {**preferences(payload), "repo": repo, "device": device, "name": name}
        with self.client() as client:
            remote = GitHub(client, repo, token)
            config["repo_id"] = remote.id
            remote.files()
            credentials(device, "save", token)
            try:
                if credentials(device, "read") != token:
                    raise SyncError("vault")
                # Test actual Contents permission with just the user-selected device alias.
                remote.create(f"lede/v1/{device}/device/{device}.json",
                              encode({"version": 1, "name": name, "at": utc_now(), "changes": []}))
                self.save(config)
            except Exception:
                credentials(device, "delete")
                raise
        self.run()

    def disconnect(self):
        if self.config:
            self.save({**self.config, "auto": False})
            credentials(self.config["device"], "delete")
            self.save({})

    def run(self, resolution=None, exiting=False):
        config = self.config
        device, rid = config["device"], config["repo_id"]
        if not exiting:
            backfill(self.cfg, self.db)
        with self.db.connect() as conn:
            state = load_state(conn, rid)
            if exiting:
                # Flush only outgoing edits on exit. Never download into a closing reader.
                capture(state, Library(self.cfg, conn, state, config["groups"]), config)
                if not any(outgoing(state, config)):
                    return
                save_state(conn, rid, state)
        token = credentials(device, "read")
        with self.client(exiting) as client:
            remote = GitHub(client, config["repo"], token, rid)
            files = remote.files()
            if any(files.get(path) != sha for path, sha in state["seen"].items()):
                raise SyncError("history")
            incoming = []
            if not exiting:
                for path, sha in files.items():
                    if path in state["seen"] or PATH.fullmatch(path)[2] not in [*config["groups"], "device"]:
                        continue
                    incoming.append((path, sha, remote.read(sha)))
                # A long initial fetch must not grant permission to write to a changed repository.
                if incoming:
                    remote = GitHub(client, config["repo"], token, rid)
                # Background requests can still save notes during all the network I/O.
                with self.db.connect() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    received = merge(self.cfg, conn, state, config, incoming, resolution)
                    save_state(conn, rid, state)
                if received:
                    self.revision += 1
            sent = 0
            for path, raw, batch in outgoing(state, config):
                sha = blob_sha(raw)
                if path not in files:
                    remote.create(path, raw)
                elif files[path] != sha:
                    raise SyncError("history")
                state["seen"][path] = sha
                for change in batch:
                    state["pending"].pop(change["key"], None)
                sent += len(batch)
                with self.db.connect() as conn:
                    save_state(conn, rid, state)
            if not exiting:
                self.save({**config, "last": utc_now(), "sent": sent, "received": received, "error": ""})

    def perform(self, action, payload):
        if not self.lock.acquire(blocking=False):
            raise SyncError("busy")
        try:
            if action == "connect":
                self.connect(payload)
            elif action == "disconnect":
                self.disconnect()
            elif not self.config:
                raise SyncError("disconnected")
            elif action == "options":
                self.save({**self.config, **preferences(payload)})
            elif action == "undo":
                self.save({**self.config, "auto": False})
                rid = self.config["repo_id"]
                with self.db.connect() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    state = load_state(conn, rid)
                    undo_last(self.cfg, conn, state, payload["id"])
                    save_state(conn, rid, state)
                self.revision += 1
            elif action == "resolve":
                self.run((payload["key"], payload["id"], payload["options"]))
            elif action == "run":
                if not payload.get("automatic") or self.config["auto"]:
                    self.run()
            elif action == "exit" and self.config["auto"]:
                self.run(exiting=True)
        except Exception as exc:
            code = exc.args[0] if isinstance(exc, SyncError) else "invalid"
            if self.config and action in {"connect", "run", "resolve", "exit"}:
                self.save({**self.config, "error": code})
            raise SyncError(code) from None
        finally:
            self.lock.release()

    def on_exit(self):
        if self.config.get("auto"):
            try:
                self.perform("exit", {})
            except SyncError:
                pass  # Durable queue or local records will be retried on next start.
