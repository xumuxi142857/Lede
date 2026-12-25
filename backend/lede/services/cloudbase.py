"""Tencent CloudBase PG / Auth v3 native and Auth v4 compatibility API. No service credential."""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from uuid import UUID

import httpx

from .sync_common import SyncError, credentials

LIMIT = 200 * 1024 * 1024
BUCKET = "/storage/v1/object/lede-papers"
PAPERS = "/rest/v1/lede_papers"
EVENTS = "/rest/v1/lede_events"
HEX = re.compile("[0-9a-f]{64}")


def vault(device, action, kind, value=""):
    return credentials(device, action, value, provider="CloudBase." + kind)


def endpoint(env):
    if not isinstance(env, str) or not re.fullmatch("[a-z0-9][a-z0-9-]{2,61}[a-z0-9]", env):
        raise SyncError("environment")
    return "https://" + env + ".api.tcloudbasegateway.com/supabase"


def check_key(key):
    if not isinstance(key, str):
        raise SyncError("key_format")
    # Some consoles wrap the displayed client JWT. Only discard whitespace,
    # never change the case or strip parts of the token.
    key = "".join(key.split())
    if key.lower().startswith(("akid", "sb_secret_", "secret", "tcb_secret", "service_role")):
        raise SyncError("server_key")
    if not re.fullmatch(r"[A-Za-z0-9._=-]{20,4096}", key):
        raise SyncError("key_format")
    if key.startswith("eyJ"):
        try:
            _, payload, _ = key.split(".")
            claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            if claims.get("role") in ("service_role", "admin", "postgres"):
                raise SyncError("server_key")
            if not (claims.get("role") == "anon" or claims.get("sub") == "anon"):
                raise SyncError("key_format")
        except (ValueError, IndexError, AttributeError):
            raise SyncError("key_format") from None
    return key


def failure(response, path):
    # Never expose response bodies, request headers or credentials in API errors.
    status = response.status_code
    try:
        data = response.json()
        reason = str(data.get("error_code") or data.get("code") or data.get("error") or "")
        message = str(data.get("message") or data.get("error_description") or data.get("msg") or "").lower()
    except (ValueError, AttributeError):
        reason, message = "", ""
    if status == 429:
        return "limit"
    if status >= 500:
        return "unavailable"
    if status == 413:
        return "size"
    if status == 409 or reason in ("Duplicate", "23505", "ResourceAlreadyExists") or "already exists" in message:
        return "exists"
    if reason in ("email_not_confirmed", "email_not_verified"):
        return "unverified"
    if reason in ("signup_disabled", "email_provider_disabled"):
        return "provider"
    if reason in ("weak_password", "user_already_exists", "email_exists"):
        return "signup"
    if reason.lower() in ("captcha_required", "invalid_captcha"):
        return "captcha"
    if reason.lower() in ("invalid_grant", "invalid_credentials", "invalid_password") and "token" not in message and "refresh" not in path and not path.endswith("/token"):
        return "password"
    if reason.upper() in ("INVALID_API_KEY", "INVALID_ACCESS_KEY", "INVALID_APIKEY") or any(
            phrase in message for phrase in ("invalid api key", "invalid apikey", "invalid access key")):
        return "key"
    if path.startswith("/auth/v1/"):
        if status == 404:
            return "environment"
        if "refresh_token" in path or path.endswith(("/user", "/token")):
            return "expired"
        if reason in ("invalid_verification_code", "otp_expired"):
            return "code"
        if status in (401, 403):
            return "auth_rejected"
        if path.endswith("/verification"):
            return "provider"
        if path.endswith("/verify"):
            return "code"
        if path.endswith("/signup"):
            return "signup"
        return "password"
    if status == 401:
        return "expired"
    if status == 403 or reason == "42501":
        return "policy"
    if status == 404 or reason in ("PGRST205", "42P01", "NoSuchBucket") or "bucket not found" in message:
        return "setup"
    return "cloud"


class CloudAPI:
    def __init__(self, client, env, key, device, uid=None, version="v4"):
        self.client = client
        if version not in ("v3", "v4"):
            raise SyncError("environment")
        self.version = version
        self.base = endpoint(env)
        self.pending = None
        if self.version == "v3":
            self.base = self.base.removesuffix("/supabase")
        self.key = check_key(key)
        self.device = device
        self.uid = uid
        self.access = ""
        self.expires = 0

    def url(self, path):
        if self.version == "v3":
            path = path.replace("/rest/v1/", "/v1/rdb/rest/", 1).replace("/storage/v1/", "/v1/storages/", 1)
        return self.base + path

    def headers(self):
        return {"apikey": self.key, "x-device-id": self.device, "Authorization": "Bearer " + (self.access or self.key)}

    def request(self, method, path, **kwargs):
        if not path.startswith("/auth/"):
            self.ensure_session()
        headers = {**self.headers(), **kwargs.pop("headers", {})}
        response = self.client.request(method, self.url(path), headers=headers, follow_redirects=False, **kwargs)
        if not response.is_success:
            raise SyncError(failure(response, path))
        return response.json() if response.content.strip() else None

    def session(self, grant, email=None):
        if not grant.get("access_token") or not grant.get("refresh_token"):
            raise SyncError("unverified")
        if self.version == "v3":
            uid = str(grant.get("sub") or (self.uid if email is None else "") or "")
            if not re.fullmatch("[a-zA-Z0-9_-]{1,64}", uid):
                raise SyncError("account")
        else:
            user = grant["user"]
            uid = str(UUID(user["id"]))
            email = user.get("email")
            if not email or user.get("is_anonymous"):
                raise SyncError("account")
        if self.uid and self.uid != uid:
            raise SyncError("account")
        self.uid = uid
        self.access = grant["access_token"]
        self.expires = time.monotonic() + int(grant.get("expires_in", 3600)) - 60
        vault(self.device, "save", "refresh", grant["refresh_token"])
        return email

    def authenticate(self, action, payload):
        email = payload.get("email", "").strip()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) or len(email) > 254:
            raise SyncError("email")
        native = self.version == "v3"
        if action == "signup" and native:
            result = self.request("POST", "/auth/v1/verification", json={"email": email, "target": "ANY"})
            self.pending = (email, result["verification_id"])
            raise SyncError("unverified")
        if action == "verify":
            code = payload.get("code", "").strip()
            if not re.fullmatch("[0-9]{4,10}", code):
                raise SyncError("code")
            if not native:
                grant = self.request("POST", "/auth/v1/verify", json={"type": "email", "email": email, "token": code})
                return self.session(grant)
        password = payload.get("password")
        if not isinstance(password, str) or not password or (action != "login" and len(password) < 8):
            raise SyncError("weak")
        if action == "verify":
            if not self.pending or self.pending[0] != email:
                raise SyncError("code")
            result = self.request("POST", "/auth/v1/verification/verify",
                                  json={"verification_id": self.pending[1], "verification_code": code})
            grant = self.request("POST", "/auth/v1/signup", json={
                "email": email, "password": password, "verification_token": result["verification_token"]})
            self.pending = None
        elif native:
            grant = self.request("POST", "/auth/v1/signin", json={"username": email, "password": password})
        else:
            url = "/auth/v1/signup" if action == "signup" else "/auth/v1/token?grant_type=password"
            grant = self.request("POST", url, json={"email": email, "password": password})
        return self.session(grant, email)

    def ensure_session(self):
        if self.access and time.monotonic() < self.expires:
            return
        refresh = vault(self.device, "read", "refresh")
        if not refresh or not self.uid:
            raise SyncError("expired")
        if self.version == "v3":
            self.session(self.request("POST", "/auth/v1/token",
                                      json={"grant_type": "refresh_token", "refresh_token": refresh}))
        else:
            self.session(self.request("POST", "/auth/v1/token?grant_type=refresh_token",
                                      json={"refresh_token": refresh}))

    def remote_papers(self):
        result = {}
        offset = 0
        while True:
            rows = self.request("GET", PAPERS, params={"select": "*", "owner_id": "eq." + self.uid,
                                                       "order": "digest.asc", "limit": 100, "offset": offset})
            for row in rows:
                digest = row["digest"]
                if (row["owner_id"] != self.uid or not HEX.fullmatch(digest)
                        or not HEX.fullmatch(row["reader_hash"]) or str(UUID(row["revision"])) != row["revision"]
                        or not 0 < row["pdf_bytes"] <= LIMIT or not 0 < row["reader_bytes"] <= LIMIT):
                    raise SyncError("integrity")
                result[digest] = row
            offset += len(rows)
            if len(rows) < 100:
                break
        return result

    def events(self, cursor):
        while True:
            rows = self.request("GET", EVENTS, params={"owner_id": "eq." + self.uid, "seq": "gt." + str(cursor),
                                                       "order": "seq.asc", "limit": 80})
            for row in rows:
                if row["owner_id"] != self.uid or row["seq"] <= cursor:
                    raise SyncError("integrity")
                cursor = row["seq"]
                yield row
            if len(rows) < 80:
                break

    def put_events(self, rows):
        return self.request("POST", EVENTS, params={"on_conflict": "owner_id,batch"},
                            headers={"Prefer": "resolution=ignore-duplicates,return=minimal"}, json=rows)

    def add_paper(self, manifest):
        rows = self.request("POST", PAPERS, headers={"Prefer": "return=representation"},
                            json={**manifest, "owner_id": self.uid})
        return rows[0]

    def forget(self, manifest):
        # Delete only the revision the user confirmed. Reading events cascade with it.
        self.request("DELETE", PAPERS, params={"owner_id": "eq." + self.uid,
                     "digest": "eq." + manifest["digest"], "revision": "eq." + manifest["revision"]})
        self.remove_files(manifest)

    def remove_files(self, manifest):
        self.request("DELETE", BUCKET, json={"prefixes": [self.object_name(manifest, reader) for reader in (True, False)]})

    def object_name(self, manifest, reader):
        name = manifest["reader_hash"] + ".zip" if reader else "source.pdf"
        return self.uid + "/" + manifest["digest"] + "/" + manifest["revision"] + "/" + name

    def upload(self, manifest, reader, file):
        path = BUCKET + "/" + self.object_name(manifest, reader)
        try:
            with file.open("rb") as stream:
                self.request("POST", path, headers={
                    "Content-Type": "application/zip" if reader else "application/pdf",
                    "Content-Length": str(file.stat().st_size), "x-upsert": "false",
                }, content=stream)
        except SyncError as exc:
            if str(exc) != "exists":
                raise
            # A previous attempt may have timed out after a successful upload.
            self.download(manifest, reader, None)

    def download(self, manifest, reader, dest):
        self.ensure_session()
        path = BUCKET + "/" + self.object_name(manifest, reader)
        size = manifest["reader_bytes" if reader else "pdf_bytes"]
        sha = hashlib.sha256()
        with self.client.stream("GET", self.url(path), headers=self.headers(), follow_redirects=False) as resp:
            if not resp.is_success:
                resp.read()
                raise SyncError(failure(resp, path))
            for chunk in resp.iter_bytes(128 * 1024):
                size -= len(chunk)
                if size < 0:
                    raise SyncError("integrity")
                sha.update(chunk)
                if dest is not None:
                    dest.write(chunk)
        if size or sha.hexdigest() != manifest["reader_hash" if reader else "digest"]:
            raise SyncError("integrity")
