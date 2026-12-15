from __future__ import annotations

import os
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.main import create_app
from lede.routers import zotero
from lede.services import backup


@pytest.fixture
def library(tmp_path: Path):
    cfg = AppConfig(host="127.0.0.1", port=8421, data_dir=tmp_path / "data",
                    layout_model_env_path="", max_upload_bytes=1024 * 1024)
    app = create_app(cfg, frontend_dist=tmp_path / "no_dist")
    with TestClient(app, client=("127.0.0.1", 50000)) as client:
        doc = client.post("/api/papers/load-sample").json()["paper"]
        yield client, app.state.services, doc["id"]


def test_demo_words_and_chinese_comment(library):
    client, _, pid = library
    blocks = client.get(f"/api/papers/{pid}/content").json()["blocks"]
    texts = {b["id"]: b["text"] for b in blocks}
    for word, block, index in [
        ("prosody", "p1-b2", 0), ("redundant", "p1-b2", 1),
        ("disentanglement", "p1-b3", 0), ("degraded", "p1-b3", 1),
        ("calibration", "p1-b3", 1), ("dropout", "p1-b3", 1),
        ("mitigate", "p1-b5", 0), ("modality-invariant", "p1-b5", 0),
    ]:
        sentence = texts[block].split(". ")[index].rstrip(".") + "."
        resp = client.post("/api/translate/word", json={"paper_id": pid, "word": word, "sentence": sentence})
        assert resp.status_code == 200 and resp.json()["cached"], (word, resp.text)
    annotation = client.post(f"/api/papers/{pid}/highlights", json={
        "block_id": "p2-b4", "start_offset": 3, "end_offset": 11,
        "quote": "mitigate", "comment": "实验中的缩放系数",
    })
    assert annotation.status_code == 200
    for term in ("缩放系数", "mitigate"):
        hit = client.get("/api/search", params={"q": term}).json()["items"][0]
        assert hit["block_id"] == "p2-b4"
        assert hit["match_field"] == "highlight"
        assert term in hit["snippet"]


def test_library_pages_and_lightweight_progress(library):
    client, services, pid = library
    client.patch(f"/api/papers/{pid}", json={"note_md": "test note", "scroll_ratio": 0.25, "last_block_id": "p1-b3"})
    with services.db.connect() as conn:
        conn.executemany(
            """INSERT INTO papers(id,title,parse_status,created_at,updated_at,online_metadata)
               VALUES (?,?,?,'2000','2000',?)""",
            [("p_a", "Paper A", "queued", 0), ("p_b", "Paper B", "ready", 1)],
        )
    pages = [client.get(f"/api/papers?limit=1&offset={n}").json() for n in range(3)]
    assert {page["items"][0]["id"] for page in pages} == {pid, "p_a", "p_b"}
    first = pages[0]["items"][0]
    assert first["note_md"] == first["abstract"] == ""
    assert first["has_note"] and first["note_excerpt"] == "test note" and first["tags"]
    assert pages[0]["total"] == 3 and pages[0]["counts"]["active_jobs"] == 2
    assert pages[1]["continue_reading"]["id"] == pid
    jobs = client.get("/api/papers/jobs").json()
    assert {j["id"] for j in jobs["items"]} == {"p_a", "p_b"}
    assert all("note_md" not in j for j in jobs["items"])
    assert client.get("/api/papers?limit=1&starred=true").json()["total"] == 1
    assert client.get(f"/api/papers/{pid}").json()["note_md"] == "test note"


def test_star_levels_and_legacy_clients(library):
    client, services, pid = library
    url = f"/api/papers/{pid}"
    assert client.get(url).json()["star_level"] == 1
    assert client.patch(url, json={"star_level": 3}).json()["starred"] is True
    assert client.patch(url, json={"starred": True}).json()["star_level"] == 3
    assert client.get("/api/search?q=disentanglement").json()["items"][0]["paper"]["star_level"] == 3
    for bad in (-1, 4, 1.5, True):
        assert client.patch(url, json={"star_level": bad}).status_code == 422
    assert client.get("/api/papers?star_level=4").status_code == 422
    with services.db.connect() as conn:
        conn.executemany(
            "INSERT INTO papers(id, title, created_at, updated_at) VALUES (?, 'Test', '9999', '')",
            [("p_a",), ("p_b",), ("p_c",)],
        )
    client.patch("/api/papers/p_a", json={"star_level": 2})
    client.patch("/api/papers/p_b", json={"starred": True})
    pages = [client.get(f"/api/papers?sort=stars_desc&limit=2&offset={n}").json() for n in (0, 2)]
    assert [p["star_level"] for page in pages for p in page["items"]] == [3, 2, 1, 0]
    assert pages[0]["counts"]["starred"] == 3
    assert client.get("/api/papers?starred=true").json()["total"] == 3
    assert client.get("/api/papers?star_level=2&status=unread").json()["items"][0]["id"] == "p_a"
    assert client.get("/api/papers?star_level=2&status=reading").json()["total"] == 0
    assert client.patch(url, json={"star_level": 0}).json()["starred"] is False
    assert client.patch("/api/papers/p_a", json={"starred": False}).json()["star_level"] == 0
    assert client.get("/api/papers?starred=true").json()["total"] == 1


def test_legacy_stars_upgrade_once(library):
    client, services, pid = library
    with services.db.connect() as conn:
        conn.execute("DROP INDEX idx_papers_stars")
        conn.execute("ALTER TABLE papers DROP COLUMN star_level")
        conn.execute("INSERT INTO papers(id, title, created_at, updated_at) VALUES ('plain', 'Test', '', '')")
    services.db.init_schema()
    assert client.get(f"/api/papers/{pid}").json()["star_level"] == 1
    assert client.get("/api/papers/plain").json()["star_level"] == 0
    client.patch(f"/api/papers/{pid}", json={"star_level": 3})
    services.db.init_schema()
    assert client.get(f"/api/papers/{pid}").json()["star_level"] == 3


def test_snapshot_rollback_and_limits(library, tmp_path, monkeypatch):
    client, services, pid = library
    cfg, db = services.config, services.db
    client.patch(f"/api/papers/{pid}", json={"star_level": 2})
    snap = backup.create_backup_zip(cfg, db, tmp_path / "old.zip")
    current = cfg.paper_dir(pid) / "marker"
    current.write_text("fresh")
    client.patch(f"/api/papers/{pid}", json={"title": "fresh title", "star_level": 0})
    replace = os.replace

    def fail_publish(src, dst):
        if Path(dst) == cfg.papers_dir and Path(src).parent.name.startswith("restore-"):
            raise OSError("Simulated directory lock")
        return replace(src, dst)

    with monkeypatch.context() as m:
        m.setattr(backup.os, "replace", fail_publish)
        with pytest.raises(OSError):
            backup.restore_backup_zip(cfg, db, snap)
    assert client.get(f"/api/papers/{pid}").json()["title"] == "fresh title"
    assert current.read_text() == "fresh"
    assert not (cfg.backups_tmp_dir / "rollback").exists()

    with monkeypatch.context() as m:
        m.setattr(backup, "MAX_RESTORE_UNCOMPRESSED_BYTES", 1024)
        with pytest.raises(ValueError):
            backup.create_backup_zip(cfg, db, tmp_path / "large.zip")
        assert not (tmp_path / "large.zip").exists()
    backup.restore_backup_zip(cfg, db, snap)
    assert not current.exists()
    assert client.get(f"/api/papers/{pid}").json()["star_level"] == 2
    assert client.get(f"/api/papers/{pid}").json()["title"] != "fresh title"


def test_local_zotero_picker_does_not_mutate_files(library, tmp_path, monkeypatch):
    client, _, _ = library
    test_pdf = tmp_path / "示例空格 演示.pdf"
    test_pdf.write_bytes(b"%PDF-1.7\nexample")
    endpoints = []

    async def local(endpoint, **query):
        endpoints.append(endpoint)
        if endpoint == "top":
            return httpx.Response(200, json=[{"data": {"title": "Paper", "key": "ABCDE123"}}])
        if endpoint == "ABCDE123/children":
            return httpx.Response(200, json=[{"data": {
                "title": "attachment", "key": "BCDEF123", "contentType": "application/pdf",
            }}])
        return httpx.Response(200, text=test_pdf.as_uri())

    monkeypatch.setattr(zotero, "_get", local)
    assert client.get("/api/zotero/papers").status_code == 403
    headers = {"X-Lede-Zotero": "read"}
    top = client.get("/api/zotero/papers", headers=headers).json()
    assert top["items"][0]["title"] == "Paper"
    attachments = client.get("/api/zotero/ABCDE123/attachments", headers=headers).json()
    assert attachments["items"][0]["key"] == "BCDEF123"
    assert client.get("/api/zotero/BCDEF123/pdf", headers=headers).content == test_pdf.read_bytes()
    assert client.get("/api/zotero/bad/pdf", headers=headers).status_code == 400
    assert endpoints == ["top", "ABCDE123/children", "BCDEF123/file/view/url"]
