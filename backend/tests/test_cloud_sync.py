import hashlib
import json
import uuid
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.db import Database, utc_now
from lede.main import create_app
from lede.services import cloudbase
from lede.services.backup import create_backup_zip, restore_backup_zip
from lede.services.cloud_sync import CloudSync
from lede.services.sync_common import SyncError

USER = str(uuid.uuid4())
KEY = "test_publishable_only_for_mock"
LOGIN = dict(env="lede-test-123", key=KEY, email="desk@example.org", password="random-placeholder")
PDF = b"%PDF-1.7\nsimulated paper"
DIGEST = hashlib.sha256(PDF).hexdigest()


class Cloud:
    def __init__(self):
        self.remote = {}
        self.files = {}
        self.events = []
        self.requests = []
        self.offline = False
        self.fail_upload = False
        self.uid = USER
        self.seq = 0
        self.secrets = {}

    def vault(self, device, action, kind, value=""):
        if action == "save":
            self.secrets[device, kind] = value
        elif action == "delete":
            self.secrets.pop((device, kind), None)
        return self.secrets.get((device, kind), "")

    def __call__(self, request):
        if self.offline:
            raise httpx.ReadTimeout("test")
        assert request.url.host == "lede-test-123.api.tcloudbasegateway.com"
        assert request.headers["apikey"] == KEY
        path = request.url.path.removeprefix("/supabase")
        method = request.method
        args = request.url.params
        self.requests.append((method, path))
        if path.startswith("/auth/v1/"):
            if path.endswith("signup"):
                return httpx.Response(200, json={"id": self.uid})
            if path.endswith("logout"):
                return httpx.Response(204)
            if args.get("grant_type") == "refresh_token":
                assert json.loads(request.content)["refresh_token"] == "private-refresh"
            return httpx.Response(200, json={"user": {"id": self.uid, "email": LOGIN["email"]},
                                            "refresh_token": "private-refresh", "access_token": "private-access"})
        assert request.headers["authorization"] == "Bearer private-access"
        if path == cloudbase.PAPERS:
            if method == "GET":
                assert args["owner_id"] == "eq." + self.uid
                return httpx.Response(200, json=list(self.remote.values()))
            if method == "DELETE":
                digest = args["digest"][3:]
                assert args["revision"] == "eq." + self.remote[digest]["revision"]
                del self.remote[digest]
                self.events = [r for r in self.events if r["digest"] != digest]
                return httpx.Response(204)
            data = json.loads(request.content)
            assert data["owner_id"] == self.uid
            uuid.UUID(data["revision"])
            self.remote[data["digest"]] = data
            return httpx.Response(201, json=[data])
        if path == cloudbase.EVENTS:
            if method == "GET":
                cursor = int(args["seq"][3:])
                return httpx.Response(200, json=[r for r in self.events if r["seq"] > cursor])
            for entry in json.loads(request.content):
                assert entry["owner_id"] == self.uid
                self.seq += 1
                entry["seq"] = self.seq
                self.events.append(entry)
            return httpx.Response(201)
        if path == cloudbase.BUCKET and method == "DELETE":
            for item in json.loads(request.content)["prefixes"]:
                self.files.pop(cloudbase.BUCKET + "/" + item)
            return httpx.Response(200, json=[])
        assert path.startswith(cloudbase.BUCKET + "/" + self.uid + "/")
        if method == "GET":
            return httpx.Response(200, content=self.files[path])
        if path in self.files:
            return httpx.Response(400, json={"error": "Duplicate"})
        self.files[path] = request.content
        if self.fail_upload:
            raise httpx.ReadTimeout("lost response")
        return httpx.Response(200, json={"Key": path})


@pytest.fixture
def server(monkeypatch):
    remote = Cloud()
    monkeypatch.setattr(cloudbase, "vault", remote.vault)
    monkeypatch.setattr("lede.services.cloud_sync.vault", remote.vault)
    return remote


def desktop(tmp_path, name, server):
    cfg = AppConfig("127.0.0.1", 8900, tmp_path / name, "", 100_000_000)
    cfg.ensure_dirs()
    db = Database(cfg.db_path)
    db.init_schema()
    return CloudSync(cfg, db, httpx.MockTransport(server))


def seed(desk):
    d = desk.cfg.paper_dir("p_old")
    d.mkdir()
    (d / "source.pdf").write_bytes(PDF)
    (d / "assets").mkdir()
    for name in ("p1-b2.png", "p1-if1.png"):
        (d / "assets" / name).write_bytes(b"\x89PNG\r\n\x1a\nsimulated image")
    (d / "blocks.json").write_text(json.dumps({"page_count": 2, "plain_text": "An example",
        "blocks": [{"id": "p1-b1", "text": "An example [[INLINE_IMG:p1-if1.png|17|12]]"},
                   {"id": "p1-b2", "type": "asset", "asset_url": "/api/papers/p_old/assets/p1-b2.png"}]}))
    with desk.db.connect() as c:
        now = utc_now()
        c.execute("""INSERT INTO papers(id,title,pdf_sha256,parse_status,created_at,updated_at,note_md,star_level,
                     starred,reading_status,scroll_ratio,last_block_id,last_read_at)
                     VALUES('p_old','Reading',?,'ready',?,?,'test note',2,1,'reading',0.7,'p1-b1',?)""",
                  (DIGEST, now, now, now))
        c.execute("INSERT INTO collections(id,name,created_at) VALUES('c','Topic',?)", (now,))
        c.execute("INSERT INTO collections(id,name,parent_id,created_at) VALUES('cc','Topic 2','c',?)", (now,))
        c.execute("INSERT INTO paper_collections VALUES('p_old','cc')")
        c.execute("""INSERT INTO vocab_entries(id,paper_id,block_id,start_offset,end_offset,term,meaning,
                     source_sentence,created_at) VALUES('v','p_old','p1-b1',3,10,'example','sample','An example',?)""", (now,))
        c.execute("""INSERT INTO highlights(id,paper_id,block_id,start_offset,end_offset,quote,comment,created_at,
                     updated_at) VALUES('h','p_old','p1-b1',3,10,'example','comment',?,?)""", (now, now))


def enable(sync, selected=True):
    papers = [p["digest"] for p in sync.status()["papers"]]
    sync.perform("options", {"listed": papers, "selected": papers if selected else [], "future": True, "auto": True})


def test_cloud_two_libraries_and_conflict(tmp_path, server):
    a, b = [desktop(tmp_path, name, server) for name in ("A", "B")]
    seed(a)
    a.perform("login", LOGIN)
    assert not server.files
    enable(a)
    assert len(server.files) == 2 and len(server.remote) == 1
    b.perform("login", LOGIN)
    enable(b)
    with b.db.connect() as c:
        paper = c.execute("SELECT * FROM papers").fetchone()
        assert paper["id"] != "p_old" and paper["parse_status"] == "ready"
        assert paper["note_md"] == "test note" and paper["star_level"] == 2 and paper["scroll_ratio"] == 0.7
        assert c.execute("SELECT COUNT(*) FROM collections").fetchone()[0] == 2
        assert c.execute("SELECT COUNT(*) FROM paper_collections").fetchone()[0] == 1
        assert c.execute("SELECT term FROM vocab_entries").fetchone()[0] == "example"
        assert c.execute("SELECT comment FROM highlights").fetchone()[0] == "comment"
        assert c.execute("SELECT count(*) FROM papers_fts WHERE papers_fts MATCH 'Reading'").fetchone()[0]
        c.execute("UPDATE papers SET note_md='B'")
    folder = b.cfg.paper_dir(paper["id"])
    assert (folder / "source.pdf").read_bytes() == PDF
    assert len(list((folder / "assets").glob("*.png"))) == 2
    assert "/api/papers/" + paper["id"] + "/" in (folder / "blocks.json").read_text()
    server.requests.clear()
    with a.db.connect() as c:
        c.execute("UPDATE papers SET note_md='A'")
    a.perform("run", {})
    b.perform("run", {})
    conflict = b.status()["conflicts"][0]
    options = conflict["options"]
    choice = next(o for o in options if o["value"]["note_md"] == "A")
    b.perform("resolve", {"key": conflict["key"], "options": [o["id"] for o in options], "id": choice["id"]})
    a.perform("run", {})
    assert not a.status()["conflicts"] and not b.status()["conflicts"]
    assert not any("/storage/" in path for _, path in server.requests)
    with b.db.connect() as c:
        assert c.execute("SELECT note_md FROM papers").fetchone()[0] == "A"
    b.perform("forget", {"digest": DIGEST})
    assert not server.files and not server.remote and not server.events
    a.perform("run", {})
    assert not server.remote and not a.status()["papers"][0]["selected"]
    assert (folder / "source.pdf").exists()


def test_cloud_offline_recovery_and_integrity(tmp_path, server):
    a = desktop(tmp_path, "A", server)
    seed(a)
    a.perform("login", LOGIN)
    enable(a, selected=False)
    assert not server.files and not server.events
    server.fail_upload = True
    with pytest.raises(SyncError, match="network"):
        enable(a)
    assert not server.remote and len(server.files) == 1
    server.fail_upload = False
    a = desktop(tmp_path, "A", server)
    a.perform("run", {"automatic": True})
    assert len(server.files) == 2
    b = desktop(tmp_path, "B", server)
    b.perform("login", LOGIN)
    path = next(k for k in server.files if k.endswith(".zip"))
    server.files[path] += b"x"
    with pytest.raises(SyncError, match="integrity"):
        enable(b)
    assert not list(b.cfg.papers_dir.iterdir())
    with b.db.connect() as c:
        assert c.execute("SELECT count(*) FROM papers").fetchone()[0] == 0
    server.files[path] = server.files[path][:-1]
    b.perform("run", {})
    assert len(b.status()["papers"]) == 1


def test_auth_api_and_restore(tmp_path, server):
    a = desktop(tmp_path, "A", server)
    app = create_app(a.cfg)
    app.state.cloud_sync = a
    with TestClient(app) as client:
        assert client.post("/api/cloud/login", json=LOGIN, headers={"Origin": "https://example.org"}).status_code == 403
        assert client.post("/api/cloud/login", json={**LOGIN, "env": "https://example.org"}).status_code == 400
        assert client.post("/api/cloud/login", json={**LOGIN, "key": "sb_secret_" + "X"*30}).status_code == 400
        assert not server.requests
        r = client.post("/api/cloud/signup", json=LOGIN)
        assert r.json()["detail"] == "unverified"
        r = client.post("/api/cloud/verify", json={**LOGIN, "code": "123456"})
        assert r.json()["signed"] and not r.json()["enabled"]
        for secret in ("private-refresh", "private-access", "123456", LOGIN["password"], KEY):
            assert secret not in r.text + a.path.read_text()
        seed(a)
        enable(a)
        archive = create_backup_zip(a.cfg, a.db, tmp_path / "backup.zip")
        with zipfile.ZipFile(archive) as z:
            assert "cloudbase.json" not in z.namelist() and b"cloud_state" not in z.read("lede.db")
        restore_backup_zip(a.cfg, a.db, archive)
        assert not a.status()["enabled"]
        r = client.post("/api/cloud/logout", json={})
        assert not r.json()["signed"] and (a.profile["device"], "refresh") not in server.secrets
        server.uid = str(uuid.uuid4())
        assert client.post("/api/cloud/login", json=LOGIN).json()["detail"] == "account"


def test_native_pg_auth_and_two_devices(tmp_path, server):
    server.uid = "9876543210123456789"
    seen = []

    def native(request):
        path = request.url.path
        seen.append(path)
        if path.startswith("/auth/v1/"):
            body = json.loads(request.content)
            if path.endswith("/verification"):
                assert body == {"email": LOGIN["email"], "target": "ANY"}
                return httpx.Response(200, json={"verification_id": "challenge"})
            if path.endswith("/verify"):
                assert body == {"verification_id": "challenge", "verification_code": "123456"}
                return httpx.Response(200, json={"verification_token": "example"})
            if path.endswith("/signup"):
                assert body["verification_token"] == "example" and body["email"] == LOGIN["email"]
            elif path.endswith("/signin"):
                assert body["username"] == LOGIN["email"] and body["password"] == LOGIN["password"]
            elif path.endswith("/token"):
                assert body == {"grant_type": "refresh_token", "refresh_token": "private-refresh"}
            elif path.endswith("/signout"):
                return httpx.Response(204)
            else:
                raise AssertionError(path)
            return httpx.Response(200, json={"access_token": "private-access", "refresh_token": "private-refresh",
                                              "sub": server.uid})
        assert path.startswith(("/v1/rdb/rest/", "/v1/storages/"))
        request.url = request.url.copy_with(path=path.replace("/v1/rdb/rest/", "/rest/v1/").replace(
            "/v1/storages/", "/storage/v1/"))
        return server(request)

    a = desktop(tmp_path, "A", native)
    seed(a)
    creds = {**LOGIN, "authVersion": "v3"}
    with pytest.raises(SyncError, match="unverified"):
        a.perform("signup", {**creds, "password": ""})
    a.perform("verify", {**creds, "code": "123456", "key": ""})
    enable(a)
    b = desktop(tmp_path, "B", native)
    b.perform("login", creds)
    enable(b)
    assert b.status()["papers"][0]["local"]
    b = desktop(tmp_path, "B", native)
    b.perform("run", {})
    assert "/auth/v1/token" in seen
    b.perform("logout", {})
    assert seen[-1] == "/auth/v1/user/signout"
    assert not b.status()["signed"]


def test_paper_republication_has_distinct_objects(tmp_path, server):
    a = desktop(tmp_path, "A", server)
    seed(a)
    a.perform("login", LOGIN)
    enable(a)
    old = set(server.files)
    a.perform("forget", {"digest": DIGEST})
    enable(a)
    assert not old & set(server.files) and len(server.files) == 2

def test_portable_hint_is_not_a_login(tmp_path, server, monkeypatch):
    monkeypatch.setattr("lede.services.cloud_sync.get_exec_dir", lambda: tmp_path)
    path = tmp_path / "lede-cloud.json"
    path.write_text(json.dumps({"env": LOGIN["env"], "authVersion": "v3", "key": KEY}))
    desk = desktop(tmp_path, "hint", server)
    status = desk.status()
    assert not status["signed"] and not status["env"] and not server.requests
    assert status["suggestedEnv"] == LOGIN["env"] and status["authVersion"] == "v3"
    assert KEY not in json.dumps(status)
    with pytest.raises(SyncError, match="auth_version"):
        desk.perform("signup", {**LOGIN, "authVersion": "v4"})
    assert not server.requests
    path.write_text(json.dumps({"env": "https://example.org", "authVersion": "v3"}))
    assert "suggestedEnv" not in desktop(tmp_path, "bad_hint", server).status()

def test_cloudbase_error_messages_and_wrapped_key():
    import base64
    payload = base64.urlsafe_b64encode(b'{"sub":"anon","scope":"anonymous"}').decode().strip("=")
    key = f"eyJhbGciOiJSUzI1NiJ9.{payload}.example"
    assert cloudbase.check_key(key[:24] + "\n " + key[24:]) == key
    with pytest.raises(SyncError, match="server_key"):
        cloudbase.check_key("sb_secret_" + "x" * 40)
    with pytest.raises(SyncError, match="key_format"):
        cloudbase.check_key("eyJ-incomplete")
    path = "/auth/v1/signup"
    for status, reason, expected in [(403, "forbidden", "auth_rejected"), (401, "INVALID_API_KEY", "key"),
                                     (403, "captcha_required", "captcha"), (400, "email_provider_disabled", "provider")]:
        assert cloudbase.failure(httpx.Response(status, json={"error": reason}), path) == expected


def test_cloud_syncs_research_card_tags_and_highlight_card_field(tmp_path, server):
    a, b = [desktop(tmp_path, name, server) for name in ("A", "B")]
    seed(a)
    with a.db.connect() as c:
        c.execute(
            "UPDATE papers SET one_liner=?, card_json=? WHERE id='p_old'",
            (
                "Multimodal affective reasoning baseline.",
                json.dumps({
                    "role": "baseline",
                    "problem": "Nested belief tracking",
                    "method": "Dynamic character interaction graph",
                }, ensure_ascii=False),
            ),
        )
        c.execute("INSERT INTO tags(id, name) VALUES('t_mm', '多模态'), ('t_ac', '情感计算')")
        c.execute("INSERT INTO paper_tags(paper_id, tag_id) VALUES('p_old', 't_mm'), ('p_old', 't_ac')")
        c.execute("UPDATE highlights SET card_field='method' WHERE id='h'")
    a.perform("login", LOGIN)
    enable(a)
    b.perform("login", LOGIN)
    enable(b)
    with b.db.connect() as c:
        paper = c.execute("SELECT id, one_liner, card_json FROM papers").fetchone()
        assert paper["one_liner"] == "Multimodal affective reasoning baseline."
        card = json.loads(paper["card_json"])
        assert card["role"] == "baseline"
        assert card["method"] == "Dynamic character interaction graph"
        tag_names = sorted(
            r[0]
            for r in c.execute(
                "SELECT t.name FROM paper_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.paper_id=?",
                (paper["id"],),
            )
        )
        assert tag_names == sorted(["多模态", "情感计算"])
        hl = c.execute("SELECT card_field FROM highlights").fetchone()
        assert hl["card_field"] == "method"


def test_windows_chunked_credentials_roundtrip(monkeypatch):
    import sys
    import types
    from lede.services import sync_common

    store: dict[tuple[str, str], str] = {}

    class FakeWinVault:
        persist = ""

        def set_password(self, service, user, password):
            if len(password.encode("utf-16-le")) > 2560:
                raise RuntimeError("Windows CredWrite 2560-byte limit exceeded")
            store[(service, user)] = password

        def get_password(self, service, user):
            return store.get((service, user))

        def delete_password(self, service, user):
            store.pop((service, user), None)

    win_mod = types.ModuleType("keyring.backends.Windows")
    win_mod.WinVaultKeyring = FakeWinVault
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setitem(sys.modules, "keyring.backends.Windows", win_mod)

    long_secret = "eyJ" + ("A" * 1600)
    sync_common.credentials("dev1.key", "save", long_secret, provider="CloudBase")
    assert sync_common.credentials("dev1.key", "read", provider="CloudBase") == long_secret
    assert len(store) == 3  # manifest + 2 chunks

    # Overwriting with a shorter secret cleans up old chunk entries
    sync_common.credentials("dev1.key", "save", "short-token", provider="CloudBase")
    assert sync_common.credentials("dev1.key", "read", provider="CloudBase") == "short-token"
    assert len(store) == 1

    # Deleting removes everything
    sync_common.credentials("dev1.key", "delete", provider="CloudBase")
    assert sync_common.credentials("dev1.key", "read", provider="CloudBase") == ""
    assert not store

