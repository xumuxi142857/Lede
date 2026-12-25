"""Private GitHub repository transport. Credentials never enter the library."""
from __future__ import annotations

import base64
import hashlib
import json
import re
from urllib.parse import quote

import httpx

from .sync_common import SyncError, credentials


def repository(value: str) -> str:
    repo = value.strip().removeprefix("https://github.com/").rstrip("/").removesuffix(".git")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}", repo):
        raise SyncError("repository")
    if repo.split("/")[1] in {".", ".."}:
        raise SyncError("repository")
    return repo


def encode(data: dict) -> bytes:
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


MAX_BATCH = 650_000
PATH = re.compile(r"lede/v1/([a-f0-9]{32})/(device|vocab|highlights|notes|progress|status|shelves)/[a-f0-9]{32}\.json")


class GitHub:
    def __init__(self, client: httpx.Client, repo: str, token: str, expected_id: int | None = None):
        if not re.fullmatch(r"github_pat_[A-Za-z0-9_]{15,250}", token):
            raise SyncError("token")
        self.client = client
        self.base = "https://api.github.com/repos/" + repository(repo)
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"}
        info = self.request("GET", "")
        if info.get("private") is not True or info.get("visibility", "private") != "private":
            raise SyncError("private")
        if expected_id is not None and expected_id != info["id"]:
            raise SyncError("changed")
        self.id = int(info["id"])
        if info.get("archived") or info.get("disabled"):
            raise SyncError("write")
        self.branch = info["default_branch"]

    def request(self, method, path, **kwargs):
        try:
            response = self.client.request(method, self.base + path, headers=self.headers,
                                           follow_redirects=False, **kwargs)
        except httpx.HTTPError:
            raise SyncError("network") from None
        code = response.status_code
        if code == 401:
            raise SyncError("token")
        if code == 429 or (code == 403 and response.headers.get("x-ratelimit-remaining") == "0"):
            raise SyncError("limit")
        if code == 409 and "/git/trees/" in path:
            raise SyncError("empty")
        if code in (403, 404, 422):
            raise SyncError("write" if method == "PUT" else "access")
        if code not in (200, 201):
            raise SyncError("network")
        return response.json()

    def files(self):
        tree = self.request("GET", "/git/trees/" + quote(self.branch, safe="") + "?recursive=1")
        if tree.get("truncated"):
            raise SyncError("limit")
        result = {}
        for entry in tree["tree"]:
            if entry["type"] != "blob" or not PATH.fullmatch(entry["path"]):
                continue
            if entry.get("size", 0) > MAX_BATCH or not re.fullmatch("[0-9a-f]{40}", entry["sha"]):
                raise SyncError("invalid")
            result[entry["path"]] = entry["sha"]
        return result

    def read(self, sha):
        blob = self.request("GET", "/git/blobs/" + sha)
        if blob["encoding"] != "base64" or len(blob["content"]) > 2 * MAX_BATCH:
            raise SyncError("invalid")
        raw = base64.b64decode(blob["content"])
        if len(raw) > MAX_BATCH or blob_sha(raw) != sha:
            raise SyncError("invalid")
        return json.loads(raw)

    def create(self, path: str, raw: bytes):
        if not PATH.fullmatch(path) or len(raw) > MAX_BATCH:
            raise SyncError("limit")
        # Immutable paths. Never supply a SHA to overwrite an existing file.
        result = self.request("PUT", "/contents/" + path, json={
            "message": "Lede sync", "branch": self.branch,
            "content": base64.b64encode(raw).decode("ascii"),
        })
        if result["content"]["sha"] != blob_sha(raw):
            raise SyncError("invalid")


def blob_sha(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()
