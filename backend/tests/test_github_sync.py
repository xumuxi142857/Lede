import base64
import json
import sqlite3
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.db import Database, utc_now
from lede.main import create_app
from lede.services import github_sync
from lede.services.backup import create_backup_zip
from lede.services.github_store import SyncError, blob_sha
from lede.services.github_sync import GitHubSync
from lede.services.sync_records import GROUPS

TOKEN = "github_pat_" + "x" * 66
PDF = "a" * 64


class Remote:
    def __init__(self):
        self.files = {}
        self.private = True
        self.offline = self.fail_after_write = self.readonly = False
        self.calls = 0

    def __call__(self, request):
        self.calls += 1
        assert request.url.host == "api.github.com"
        assert request.headers["authorization"] == "Bearer " + TOKEN
        if self.offline:
            raise httpx.ReadTimeout("offline")
        path = request.url.path.removeprefix("/repos/reader/Lede-Sync")
        if not path:
            result = {"private": self.private, "id": 123, "default_branch": "main"}
        elif path == "/git/trees/main":
            result = {"tree": [{"path": p, "type": "blob", "sha": blob_sha(v)} for p, v in self.files.items()]}
        elif path.startswith("/git/blobs/"):
            value = next(v for v in self.files.values() if path.endswith(blob_sha(v)))
            result = {"encoding": "base64", "content": base64.b64encode(value).decode()}
        else:
            assert request.method == "PUT" and path.startswith("/contents/lede/v1/")
            if self.readonly:
                return httpx.Response(403)
            filename = path.removeprefix("/contents/")
            assert filename not in self.files
            value = base64.b64decode(json.loads(request.content)["content"])
            self.files[filename] = value
            if self.fail_after_write:
                raise httpx.ReadTimeout("committed")
            result = {"content": {"sha": blob_sha(value)}}
        return httpx.Response(200, json=result)


@pytest.fixture()
def remote(monkeypatch):
    vault = {}

    def credentials(device, action, secret=""):
        if action == "save":
            vault[device] = secret
        if action == "delete":
            vault.pop(device, None)
        return vault.get(device, "")

    monkeypatch.setattr(github_sync, "credentials", credentials)
    remote = Remote()
    remote.vault = vault
    return remote


def computer(tmp_path, remote, name, *, digest=PDF):
    cfg = AppConfig("127.0.0.1", 8900, tmp_path / name, "", 100_000)
    cfg.ensure_dirs()
    db = Database(cfg.db_path)
    db.init_schema()
    path = cfg.paper_dir(name)
    path.mkdir()
    text = "Word in context." if name == "A" else "😀 Word in context."
    (path / "blocks.json").write_text(json.dumps({"blocks": [{"id": name, "text": text}]}))
    with db.connect() as conn:
        conn.execute("""INSERT INTO papers(id,title,pdf_sha256,parse_status,created_at,updated_at,body_text)
                        VALUES(?,?,?,'ready',?,?,'DO NOT UPLOAD')""", (name, "Private title", digest, utc_now(), utc_now()))
    return GitHubSync(cfg, db, transport=httpx.MockTransport(remote))


def connect(sync, groups=GROUPS, **overrides):
    sync.perform("connect", dict({"repo": "reader/Lede-Sync", "name": sync.cfg.data_dir.name,
                                  "token": TOKEN, "auto": True, "groups": list(groups)}, **overrides))


def query(sync, sql, *args):
    with sync.db.connect() as conn:
        return [dict(row) for row in conn.execute(sql, args)]


def records(a):
    query(a, """INSERT INTO vocab_entries(id,paper_id,block_id,start_offset,end_offset,term,meaning,source_sentence,
             kind,note,mastery,created_at) VALUES('va','A','A',0,4,'Word','meaning','Word in context.',
             'expression','my note','learning',?)""", utc_now())
    query(a, """INSERT INTO highlights(id,paper_id,block_id,start_offset,end_offset,quote,style,comment,created_at,updated_at)
             VALUES('ha','A','A',0,4,'Word','wavy','comments',?,?)""", utc_now(), utc_now())
    query(a, """UPDATE papers SET note_md='note',last_block_id='A',last_read_excerpt='Word',scroll_ratio=0.6,
             last_read_at=?,starred=1,star_level=3,reading_status='reading'""", utc_now())


def test_two_independent_computers_remap_dedupe_delete_undo(tmp_path, remote):
    a, b = computer(tmp_path, remote, "A"), computer(tmp_path, remote, "B")
    records(a)
    connect(a)
    connect(b)
    assert all(b"DO NOT UPLOAD" not in data and b"Private title" not in data and TOKEN.encode() not in data
               for data in remote.files.values())
    assert TOKEN not in a.path.read_text() and TOKEN not in str(a.status())
    assert query(b, "SELECT block_id,start_offset,end_offset,comment FROM highlights") == [
        {"block_id": "B", "start_offset": 3, "end_offset": 7, "comment": "comments"}]
    assert query(b, "SELECT paper_id,kind,note,mastery FROM vocab_entries") == [
        {"paper_id": "B", "kind": "expression", "note": "my note", "mastery": "learning"}]
    paper = query(b, "SELECT * FROM papers")[0]
    assert paper["star_level"] == 3 and paper["starred"] and paper["last_block_id"] == "B"
    assert paper["scroll_ratio"] == 0.6 and paper["reading_status"] == "reading" and paper["note_md"] == "note"
    n = len(remote.files)
    for s in [a, b, a, b]:
        s.perform("run", {})
    assert len(remote.files) == n
    query(b, "DELETE FROM highlights")
    query(b, "UPDATE vocab_entries SET mastery='known'")
    b.perform("run", {})
    a.perform("run", {})
    assert not query(a, "SELECT * FROM highlights")
    assert query(a, "SELECT mastery FROM vocab_entries")[0]["mastery"] == "known"
    a.perform("undo", {"id": a.status()["undo"]["id"]})
    assert len(query(a, "SELECT * FROM highlights")) == 1 and not a.status()["auto"]
    a.perform("run", {})
    b.perform("run", {})
    assert len(query(b, "SELECT * FROM highlights")) == 1


def test_concurrent_edit_resolution_and_offline_retry(tmp_path, remote):
    a, b = computer(tmp_path, remote, "A"), computer(tmp_path, remote, "B")
    connect(a)
    connect(b)
    remote.offline = True
    query(a, "UPDATE papers SET note_md='left'")
    with pytest.raises(SyncError, match="network"):
        a.perform("run", {})
    query(b, "UPDATE papers SET note_md='right'")
    remote.offline = False
    remote.fail_after_write = True
    with pytest.raises(SyncError, match="network"):
        a.perform("run", {})
    assert a.status()["pending"] == 1
    n = len(remote.files)
    remote.fail_after_write = False
    a.perform("run", {})
    assert len(remote.files) == n and not a.status()["pending"]
    b.perform("run", {})
    c = b.status()["conflicts"][0]
    options = c["options"]
    assert {o["value"]["note_md"] for o in options} == {"left", "right"}
    picked = next(o for o in options if o["name"] == "A")
    b.perform("resolve", {"key": c["key"], "id": picked["id"], "options": [o["id"] for o in options]})
    a.perform("run", {})
    for s in [a, b]:
        assert not s.status()["conflicts"]
        assert query(s, "SELECT note_md FROM papers")[0]["note_md"] == "left"


def test_missing_pdf_and_categories(tmp_path, remote):
    a, b = computer(tmp_path, remote, "A"), computer(tmp_path, remote, "B", digest="b" * 64)
    records(a)
    connect(a, ["notes", "vocab"])
    assert not any("/highlights/" in p for p in remote.files)
    connect(b, ["notes"])
    assert b.status()["waiting"] == 1
    assert query(b, "SELECT note_md FROM papers")[0]["note_md"] == ""
    query(b, "UPDATE papers SET pdf_sha256=?", PDF)
    b.perform("run", {})
    assert query(b, "SELECT note_md FROM papers")[0]["note_md"] == "note"
    assert not query(b, "SELECT * FROM vocab_entries")
    b.perform("options", {"groups": ["vocab"], "auto": False})
    b.perform("run", {})
    assert query(b, "SELECT * FROM vocab_entries")
    query(b, "DELETE FROM papers")
    b.perform("run", {})
    a.perform("run", {})
    assert query(a, "SELECT * FROM vocab_entries")


def test_security_and_backup(tmp_path, remote):
    a = computer(tmp_path, remote, "A")
    remote.private = False
    with pytest.raises(SyncError, match="private"):
        connect(a)
    assert not remote.vault and not remote.files
    remote.private = True
    remote.readonly = True
    with pytest.raises(SyncError, match="write"):
        connect(a)
    assert not remote.vault
    remote.readonly = False
    connect(a)
    assert len(remote.vault) == 1
    remote.private = False
    records(a)
    with pytest.raises(SyncError, match="private"):
        a.perform("run", {})
    assert len(remote.files) == 1
    archive = create_backup_zip(a.cfg, a.db, tmp_path / "backup.zip")
    with zipfile.ZipFile(archive) as z:
        assert "github-sync.json" not in z.namelist()
        db_path = z.extract("lede.db", tmp_path / "extracted")
        with sqlite3.connect(db_path) as db:
            assert not db.execute("SELECT name FROM sqlite_master WHERE name='github_sync'").fetchall()
    a.perform("disconnect", {})
    assert not a.path.exists() and not remote.vault


def test_local_api_no_token_echo(tmp_path, remote):
    a = computer(tmp_path, remote, "A")
    app = create_app(a.cfg)
    app.state.github_sync = a
    with TestClient(app) as client:
        assert not client.get("/api/sync/status").json()["connected"]
        assert client.post("/api/sync/run", json={}, headers={"origin": "https://example.org"}).status_code == 403
        for payload in [{"token": TOKEN}, {"token": TOKEN, "repo": "reader/Lede-Sync",
                        "auto": False, "groups": ["vocab"], "name": "A"}]:
            res = client.post("/api/sync/connect", json=payload)
            assert TOKEN not in res.text
        assert res.json()["connected"]


def test_same_selection_created_on_both_with_different_block_ids(tmp_path, remote):
    a, b = computer(tmp_path, remote, "A"), computer(tmp_path, remote, "B")
    records(a)
    query(b, """INSERT INTO vocab_entries(id,paper_id,block_id,start_offset,end_offset,term,meaning,
             source_sentence,kind,note,mastery,created_at) VALUES('vb','B','B',3,7,'Word','meaning',
             'Word in context.','expression','my note','learning',?)""", utc_now())
    connect(a)
    connect(b)
    for sync in [a, b, a]:
        sync.perform("run", {})
        assert not sync.status()["conflicts"]
        assert len(query(sync, "SELECT id FROM vocab_entries")) == 1
    query(b, "UPDATE vocab_entries SET note='changed'")
    b.on_exit()
    a.perform("run", {})
    assert query(a, "SELECT note FROM vocab_entries") == [{"note": "changed"}]


def test_ambiguous_quote_waits_and_retries(tmp_path, remote):
    a, b = computer(tmp_path, remote, "A"), computer(tmp_path, remote, "B")
    records(a)
    path = b.cfg.paper_dir("B") / "blocks.json"
    original = path.read_bytes()
    path.write_text(json.dumps({"blocks": [{"id": "new", "text": "Word or Word"}]}))
    connect(a, ["highlights"])
    connect(b, ["highlights"])
    assert not query(b, "SELECT * FROM highlights") and b.status()["waiting"] == 1
    path.write_bytes(original)
    b.perform("run", {})
    assert query(b, "SELECT comment FROM highlights") == [{"comment": "comments"}]
    assert b.status()["waiting"] == 0


def test_concurrent_delete_edit_and_stale_resolution(tmp_path, remote):
    a, b = computer(tmp_path, remote, "A"), computer(tmp_path, remote, "B")
    records(a)
    connect(a)
    connect(b)
    query(b, "DELETE FROM vocab_entries")
    query(a, "UPDATE vocab_entries SET note='first'")
    b.perform("run", {})
    a.perform("run", {})
    old = a.status()["conflicts"][0]
    assert any(o["value"] is None for o in old["options"])
    query(a, "UPDATE vocab_entries SET note='second'")
    with pytest.raises(SyncError, match="stale"):
        a.perform("resolve", {"key": old["key"], "id": old["options"][0]["id"],
                              "options": [o["id"] for o in old["options"]]})
    a.perform("run", {})
    b.perform("run", {})
    choices = b.status()["conflicts"][0]["options"]
    assert any(o["value"] and o["value"]["note"] == "second" for o in choices)
    assert any(o["value"] is None for o in choices)


def test_file_history_and_invalid_repositories(tmp_path, remote):
    a = computer(tmp_path, remote, "A")
    for value in ["../repo", "example.com/owner/repo", "https://github.com.fake/owner/repo"]:
        with pytest.raises(SyncError, match="repository"):
            connect(a, repo=value)
    assert remote.calls == 0
    connect(a)
    remote.files.clear()
    records(a)
    with pytest.raises(SyncError, match="history"):
        a.perform("run", {})
    assert not remote.files
