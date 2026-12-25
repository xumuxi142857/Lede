"""Opt-in desktop library sync. Never send a library merely because a user signed in."""
from __future__ import annotations

import hashlib
import json
import os
import threading
import uuid

import httpx

from ..config import get_bundle_root, get_exec_dir, is_frozen
from ..db import utc_now
from .cloud_papers import backfill, download_paper, local_papers, upload_paper
from .cloudbase import CloudAPI, HEX, check_key, endpoint, vault
from .github_store import PATH, encode
from .sync_common import SyncError
from .sync_merge import empty_state, merge, outgoing, undo_last
from .sync_records import GROUPS

CATEGORIES = (*GROUPS, "shelves")


def load(conn, account):
    conn.execute("CREATE TABLE IF NOT EXISTS cloud_state(account TEXT PRIMARY KEY, data TEXT NOT NULL)")
    row = conn.execute("SELECT data FROM cloud_state WHERE account=?", (account,)).fetchone()
    if row:
        return json.loads(row[0])
    return {**empty_state(), "remote": {}, "excluded": [], "observed": [], "cursor": 0,
            "enabled": False, "auto": False, "future": True, "deleted": []}


def save(conn, account, state):
    conn.execute("INSERT OR REPLACE INTO cloud_state VALUES(?,?)", (account, encode(state).decode()))


def prune(state, digest):
    prefix = digest + ":"
    for field in ("base", "heads", "pending", "ids"):
        state[field] = {k: v for k, v in state.get(field, {}).items() if not k.startswith(prefix)}
    state["papers"].pop(digest, None)
    state["conflicts"] = [c for c in state["conflicts"] if not c["key"].startswith(prefix)]
    state["undo"] = [u for u in state["undo"] if not any(i["key"].startswith(prefix) for i in u["changes"])]


def environment_hint():
    # A bundled build may ship default CloudBase client config (env + authVersion + client-only publishableKey)
    # next to the executable, inside the app bundle, or via env vars.
    # This never exposes raw keys in /status, opts in a library, or overrides a saved login.
    data = None
    exec_cfg = get_exec_dir() / "lede-cloud.json"
    if exec_cfg.is_file():
        try:
            data = json.loads(exec_cfg.read_bytes())
        except (OSError, ValueError):
            return {}
    elif is_frozen():
        bundle_cfg = get_bundle_root() / "lede-cloud.json"
        if bundle_cfg.is_file():
            try:
                data = json.loads(bundle_cfg.read_bytes())
            except (OSError, ValueError):
                return {}
    if data is None:
        env_id = os.getenv("LEDE_CLOUD_ENV", "").strip().lower()
        if env_id:
            data = {
                "env": env_id,
                "authVersion": os.getenv("LEDE_CLOUD_AUTH_VERSION", "v3").strip().lower(),
                "publishableKey": os.getenv("LEDE_CLOUD_PUBLISHABLE_KEY", "").strip(),
            }
    if not isinstance(data, dict):
        return {}
    try:
        env = str(data["env"]).strip().lower()
        endpoint(env)
        version = str(data.get("authVersion", "v3")).strip().lower()
        if version not in ("v3", "v4"):
            return {}
        hint = {"suggestedEnv": env, "authVersion": version}
        raw_key = str(data.get("publishableKey") or data.get("key") or "").strip()
        if raw_key:
            hint["_publishable_key"] = check_key(raw_key)
        return hint
    except (ValueError, KeyError, TypeError, SyncError):
        return {}


class CloudSync:
    def __init__(self, cfg, db, transport=None):
        self.cfg, self.db = cfg, db
        self.path = cfg.data_dir / "cloudbase.json"
        self.lock = threading.Lock()
        self.hint = environment_hint()
        self.pending = None
        self.revision = 0
        self.phase = None
        self.profile = {}
        self.client = httpx.Client(timeout=httpx.Timeout(60, connect=10), transport=transport, follow_redirects=False)
        self.api = None
        if self.path.exists():
            try:
                data = json.loads(self.path.read_bytes())
                if isinstance(data, dict) and all(isinstance(data.get(k), str) for k in ("env", "device")):
                    self.profile = data
            except (OSError, ValueError):
                pass

    def close(self):
        self.client.close()

    def set_profile(self, **fields):
        updated = {**self.profile, **fields}
        tmp = self.path.with_suffix(".tmp")
        tmp.write_bytes(encode(updated))
        tmp.replace(self.path)
        self.profile = updated

    def login(self, action, payload):
        env = payload.get("env", "").strip().lower() or self.hint.get("suggestedEnv", "")
        device = self.profile.get("device", uuid.uuid4().hex)
        bound = self.profile.get("bound")
        if self.profile.get("signed"):
            raise SyncError("busy")
        hint_version = self.hint.get("authVersion") if env == self.hint.get("suggestedEnv") else None
        version = payload.get("authVersion") or self.profile.get("authVersion") or hint_version or "v4"
        if self.hint.get("suggestedEnv") == env and self.hint["authVersion"] != version and not bound:
            raise SyncError("auth_version")
        if bound and (env != self.profile["env"] or version != self.profile.get("authVersion", "v4")):
            raise SyncError("account")
        key = payload.get("key", "").strip()
        if not key and self.profile.get("env") == env:
            key = vault(device, "read", "key")
        if not key and self.hint.get("suggestedEnv") == env and self.hint.get("_publishable_key"):
            key = self.hint["_publishable_key"]
        api = CloudAPI(self.client, env, key, device, bound, version)
        if action == "verify" and self.profile.get("env") == env:
            api.pending = self.pending
        try:
            email = api.authenticate(action, payload)
        except SyncError as exc:
            if str(exc) == "unverified":
                vault(device, "save", "key", api.key)
                self.pending = api.pending
                self.set_profile(env=env, device=device, authVersion=version, signed=False)
            raise
        vault(device, "save", "key", api.key)
        self.pending = None
        self.set_profile(env=env, device=device, authVersion=version, signed=True, uid=api.uid, email=email, error="")
        self.api = api
        backfill(self.cfg, self.db)

    def logout(self):
        device = self.profile.get("device")
        if not device:
            return
        try:
            if self.profile.get("signed"):
                api = self.session()
                api.ensure_session()
                url = "/auth/v1/user/signout" if api.version == "v3" else "/auth/v1/logout?scope=local"
                api.request("POST", url, json={})
        except (httpx.HTTPError, SyncError):
            pass
        finally:
            self.api = None
            self.set_profile(signed=False, email="", uid="", error="")
            vault(device, "delete", "refresh")

    def session(self):
        if not self.profile.get("signed"):
            raise SyncError("expired")
        if self.api is None:
            device = self.profile["device"]
            self.api = CloudAPI(self.client, self.profile["env"], vault(device, "read", "key"),
                                device, self.profile["uid"], self.profile.get("authVersion", "v4"))
        return self.api

    def automatic(self):
        if not self.profile.get("signed"):
            return False
        with self.db.connect() as conn:
            return load(conn, self.profile["env"] + ":" + self.profile["uid"])["auto"]

    def status(self):
        p = self.profile
        result = {"authVersion": p.get("authVersion"), "signed": bool(p.get("signed")), "env": p.get("env", ""), "email": p.get("email", ""),
                  "error": p.get("error", ""), "busy": self.lock.locked(), "phase": self.phase,
                  "revision": self.revision, "bound": bool(p.get("bound")), "papers": [], "conflicts": []}
        if not result["signed"]:
            if not p.get("bound") and self.hint:
                result["suggestedEnv"] = self.hint["suggestedEnv"]
                result["suggestedVersion"] = self.hint["authVersion"]
                result["managed"] = bool(self.hint.get("_publishable_key"))
                if not p.get("env"):
                    result["authVersion"] = self.hint["authVersion"]
            elif self.hint and self.hint.get("suggestedEnv") == p.get("env") and self.hint.get("_publishable_key"):
                result["managed"] = True
            return result
        with self.db.connect() as conn:
            state = load(conn, p["env"] + ":" + p["uid"])
        remote = state["remote"]
        local = local_papers(self.db)
        for digest in sorted(remote.keys() | local.keys()):
            row = local.get(digest)
            result["papers"].append({"digest": digest, "title": (row or remote[digest])["title"],
                "local": row is not None, "remote": digest in remote,
                "ready": not row or row["parse_status"] == "ready",
                "selected": digest not in state["excluded"] and (
                    digest in remote or state["future"] or digest in state["observed"])})
        result.update({k: state.get(k) for k in ("enabled", "auto", "future", "last", "sent", "received",
                                                 "waiting", "conflicts")})
        result["bytes"] = sum(row["pdf_bytes"] + row["reader_bytes"] for row in remote.values())
        if state["undo"]:
            record = state["undo"][0]
            result["undo"] = {"id": record["id"], "at": record["at"], "count": len(record["changes"])}
        return result

    def phase_at(self, kind, index=0, total=0):
        self.phase = {"kind": kind, "index": index, "total": total}

    def perform(self, action, payload):
        if not self.lock.acquire(blocking=False):
            raise SyncError("busy")
        try:
            if action in {"signup", "login", "verify"}:
                self.login(action, payload)
            elif action == "logout":
                self.logout()
            else:
                self.sync_action(action, payload)
        except Exception as exc:
            if isinstance(exc, SyncError):
                code = str(exc)
            elif isinstance(exc, httpx.HTTPError):
                code = "network"
            elif isinstance(exc, OSError):
                code = "disk"
            else:
                code = "integrity"
            if self.profile.get("signed") and action not in {"login", "signup", "verify", "logout"}:
                self.set_profile(error=code)
                if code == "expired":
                    self.api = None
                    self.set_profile(signed=False, uid="", email="")
            raise SyncError(code) from None
        finally:
            self.phase = None
            self.lock.release()

    def sync_action(self, action, payload):
        api = self.session()
        account = self.profile["env"] + ":" + api.uid
        with self.db.connect() as conn:
            state = load(conn, account)
        if action == "options":
            included = set(payload["selected"])
            listed = set(payload["listed"])
            if not included <= listed or any(not HEX.fullmatch(d) for d in listed):
                raise SyncError("invalid")
            if not self.profile.get("bound"):
                self.set_profile(bound=api.uid)
            state.update(present=sorted(set(state.get("present", [])) - included),
                         enabled=True, auto=payload.get("auto") is True, future=payload.get("future") is True,
                         observed=list(set(state["observed"]) | listed),
                         excluded=list((set(state["excluded"]) - listed) | (listed - included)))
            with self.db.connect() as conn:
                save(conn, account, state)
            if payload.get("saveOnly") is True:
                return
        if not state["enabled"] or self.profile.get("bound") != api.uid:
            raise SyncError("consent")
        if action == "run" and payload.get("automatic") and not state["auto"]:
            return
        if action == "undo":
            with self.db.connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                undo_last(self.cfg, conn, state, payload["id"])
                state.update(auto=False)
                save(conn, account, state)
            self.revision += 1
            return
        if action == "forget":
            digest = payload["digest"]
            old = state["remote"].get(digest)
            if not old:
                raise SyncError("stale")
            state["deleted"].append(old)
            state["excluded"] = list(set(state["excluded"]) | {digest})
            with self.db.connect() as conn:
                save(conn, account, state)
        resolution = (payload["key"], payload["id"], payload["options"]) if action == "resolve" else None
        self.run(state, account, api, resolution)
        self.set_profile(error="")

    def run(self, state, account, api, resolution):
        self.phase_at("index")
        backfill(self.cfg, self.db)
        for manifest in state["deleted"][:]:
            api.forget(manifest)
            state["deleted"].remove(manifest)
            state["remote"].pop(manifest["digest"], None)
            prune(state, manifest["digest"])
            with self.db.connect() as conn:
                save(conn, account, state)

        remote = api.remote_papers()
        local = local_papers(self.db)
        excluded = set(state["excluded"])
        observed = set(state["observed"])
        if not state["future"]:
            excluded |= local.keys() - observed
        for digest, previous in state["remote"].items():
            if digest not in remote or remote[digest]["revision"] != previous["revision"]:
                # A deliberate remote removal mustn't trigger an automatic re-upload.
                if digest not in remote:
                    excluded.add(digest)
                prune(state, digest)
        for digest in state.get("present", []):
            if digest not in local:
                # Explicit removal from this device only. Allow restoring in settings.
                excluded.add(digest)
        state.update(excluded=sorted(excluded), observed=sorted(observed | local.keys() | remote.keys()),
                     present=sorted(local), remote=remote)
        with self.db.connect() as conn:
            save(conn, account, state)
        downloads = sorted(remote.keys() - local.keys() - excluded)
        uploads = [d for d, p in local.items() if d not in remote and d not in excluded and p["parse_status"] == "ready"]
        for index, digest in enumerate(downloads, 1):
            self.phase_at("download", index, len(downloads))
            if download_paper(self.cfg, self.db, api, remote[digest]):
                self.revision += 1
        # Keep a stable object prefix across retries, but never reuse a deleted generation.
        revisions = state.setdefault("uploading", {})
        for digest in list(revisions):
            if digest in remote:
                del revisions[digest]
        for digest in uploads:
            revisions.setdefault(digest, str(uuid.uuid4()))
        if uploads:
            with self.db.connect() as conn:
                save(conn, account, state)
        for index, digest in enumerate(uploads, 1):
            self.phase_at("upload", index, len(uploads))
            remote[digest] = upload_paper(self.cfg, self.db, api, local[digest]["id"], digest, revisions[digest])
            del revisions[digest]
            with self.db.connect() as conn:
                save(conn, account, state)

        self.phase_at("records")
        local = local_papers(self.db)
        state["present"] = sorted(local)
        scope = {digest for digest in remote.keys() & local.keys() - excluded if local[digest]["parse_status"] == "ready"}
        config = {"groups": CATEGORIES, "scope": scope, "device": self.profile["device"],
                  "name": "Lede " + self.profile["device"][:5]}
        incoming = []
        cursor = state["cursor"]
        # The per-owner statement trigger serializes inserts before sequence allocation.
        for row in api.events(cursor):
            digest, path, raw = row["digest"], row["batch"], row["payload"]
            if digest not in remote or remote[digest]["revision"] != row["revision"]:
                # Another device published after the manifest snapshot. Retry next round.
                break
            state["cursor"] = max(state["cursor"], row["seq"])
            if path in state["seen"]:
                continue
            if not PATH.fullmatch(path) or not path.endswith(hashlib.sha256(raw.encode()).hexdigest()[:32] + ".json"):
                raise SyncError("integrity")
            data = json.loads(raw)
            if any(not event["key"].startswith(digest + ":") for event in data["changes"]):
                raise SyncError("integrity")
            incoming.append((path, row["seq"], data))
        with self.db.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            received = merge(self.cfg, conn, state, config, incoming, resolution)
            save(conn, account, state)
        if received:
            self.revision += 1

        sent = 0
        rows, keys, size = [], [], 0
        def flush():
            nonlocal sent, size
            api.put_events(rows)
            for key in keys:
                state["pending"].pop(key, None)
            sent += len(keys)
            for row in rows:
                state["seen"][row["batch"]] = True
            with self.db.connect() as conn:
                save(conn, account, state)
            rows.clear()
            keys.clear()
            size = 0

        for path, raw, batch in outgoing(state, config):
            digest = batch[0]["key"][:64]
            rows.append({"batch": path, "payload": raw.decode(), "owner_id": api.uid,
                         "digest": digest, "revision": remote[digest]["revision"]})
            keys.extend(e["key"] for e in batch)
            size += len(raw)
            if size >= 350_000 or len(rows) >= 80:
                flush()
        if rows:
            flush()
        state.update(sent=sent + len(uploads), received=received + len(downloads), last=utc_now())
        with self.db.connect() as conn:
            save(conn, account, state)
