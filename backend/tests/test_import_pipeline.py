from __future__ import annotations

import asyncio
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.main import create_app
from lede.routers.papers import _find_duplicate_paper
from lede.services import job_queue, metadata_enricher
from lede.services.layout_detector import NormBox
from lede.services.llm_client import ExtractedMetadataPayload
from lede.services.pdf_parser import pair_captions


@pytest.fixture
def app(tmp_path, monkeypatch):
    cfg = AppConfig("127.0.0.1", 8421, tmp_path / "data", "", 1024)
    app = create_app(cfg, frontend_dist=tmp_path / "no-dist")
    monkeypatch.setattr(app.state.services.model_manager, "find_ready_model", lambda **kw: tmp_path / "stub")
    monkeypatch.setattr(job_queue, "parse_pdf_document", fake_parse)
    return app


def fake_parse(**kwargs):
    staging = kwargs["paper_dir"] / "assets"
    staging.mkdir()
    (staging / "p1-b1-demo.png").write_bytes(b"image")
    return {
        "page_count": 1, "plain_text": "A synthetic local paper",
        "blocks": [{"id": "b1", "type": "title", "text": "A synthetic local paper", "page_idx": 0}],
        "front_matter_text": "A synthetic local paper\narXiv:2411.12345v3",
    }


def wait_until(fn, timeout=5):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        result = fn()
        if result:
            return result
        time.sleep(0.02)
    pytest.fail("Timed out waiting for a queue transition")


def upload(client, *documents, **options):
    result = client.post(
        "/api/papers/upload", files=[("files", (name, data, "application/pdf")) for name, data in documents],
        data=options,
    )
    assert result.status_code == 200, result.text
    return result.json()


def wait_idle(client):
    wait_until(lambda: client.get("/api/papers/jobs").json()["active_jobs"] == 0)


def test_mixed_upload_batch_local_only_with_key(app, monkeypatch):
    llm = AsyncMock()
    lookup = AsyncMock()
    services = app.state.services
    monkeypatch.setattr(services.llm_client, "extract_metadata", llm)
    monkeypatch.setattr(metadata_enricher, "lookup_arxiv", lookup)
    with TestClient(app) as client:
        client.put("/api/settings", json={"llm_api_key": "dummy-key"})
        body = upload(client, ("a.pdf", b"%PDF-first"), ("broken.pdf", b"xx"), ("a.pdf", b"%PDF-second"),
                      ("copy.pdf", b"%PDF-first"), ("oversize.pdf", b"%PDF-" + b"x" * 1024))
        assert len(body["items"]) == 2
        assert [(e["index"], e["code"]) for e in body["errors"]] == [(1, "INVALID_PDF"), (4, "FILE_TOO_LARGE")]
        assert body["duplicates"][0]["index"] == 3
        assert body["duplicates"][0]["reason"] == "sha256"
        wait_idle(client)
        assert len(list(services.config.papers_dir.iterdir())) == 2
        pid = body["items"][0]["id"]
        paper = client.get(f"/api/papers/{pid}").json()
        assert paper["parse_status"] == "ready"
        assert paper["arxiv_id"] == "2411.12345v3"
        with services.db.connect() as conn:
            assert _find_duplicate_paper(conn, services, "", "2411.12345v3") is not None
            assert _find_duplicate_paper(conn, services, "", "2411.12345v2") is None
            assert _find_duplicate_paper(conn, services, "", "2411.12345") is None
        assert client.post(f"/api/papers/{pid}/refresh-metadata").status_code == 200
        lookup.assert_not_awaited()
        llm.assert_not_awaited()


def test_lookup_does_not_block_next_pdf_and_keeps_manual_edits(app, monkeypatch):
    entered = threading.Event()
    release = threading.Event()

    async def slow_arxiv(client, arxiv_id):
        entered.set()
        while not release.is_set():
            await asyncio.sleep(0.01)
        return {"title": "Remote title", "authors": ["Remote Author"], "year": 2025, "venue": "ACL"}

    llm = AsyncMock(return_value=ExtractedMetadataPayload(title="Model title", year=2026, abstract="Inferred."))
    monkeypatch.setattr(app.state.services.llm_client, "extract_metadata", llm)
    monkeypatch.setattr(metadata_enricher, "lookup_arxiv", slow_arxiv)
    with TestClient(app) as client:
        client.put("/api/settings", json={"llm_api_key": "dummy-key"})
        batch = upload(client, ("a.pdf", b"%PDF-A"), ("b.pdf", b"%PDF-B"), online_metadata="true")
        ref = "/api/papers/" + batch["items"][0]["id"]
        second = "/api/papers/" + batch["items"][1]["id"]
        assert entered.wait(5)
        assert client.get(ref + "/content").status_code == 200
        wait_until(lambda: client.get(second + "/content").status_code == 200)
        assert client.get(ref).json()["metadata_pending"]
        client.patch(ref, json={"title": "My title", "year": 1999, "venue_short": "Abbr"})
        release.set()
        wait_idle(client)
        llm.assert_not_awaited()
        row = client.get(ref).json()
        assert row["title"] == "My title" and row["year"] == 1999 and row["venue_short"] == "Abbr"
        assert row["authors"] == ["Remote Author"]
        assert not row["metadata_pending"]
        assert client.get(second).json()["title"] == "Remote title"
        client.patch(ref, json={"clear_year": True})
        lookup = AsyncMock()
        monkeypatch.setattr(metadata_enricher, "lookup_arxiv", lookup)
        refreshed = client.post(ref + "/refresh-metadata?llm_metadata=true").json()
        llm.assert_awaited_once()
        lookup.assert_not_awaited()
        assert refreshed["title"] == "My title" and refreshed["year"] is None
        assert refreshed["abstract"] == "Inferred."


def test_cancel_active_and_queued_then_resume_after_restart(app, monkeypatch):
    started = threading.Event()
    finish = threading.Event()

    def held(**kw):
        started.set()
        assert finish.wait(5)
        kw["on_progress"](50)
        return fake_parse(**kw)

    monkeypatch.setattr(job_queue, "parse_pdf_document", held)
    with TestClient(app) as client:
        batch = upload(client, ("a.pdf", b"%PDF-A"), ("b.pdf", b"%PDF-B"))
        first, second = ["/api/papers/" + p["id"] for p in batch["items"]]
        assert started.wait(5)
        assert client.get(first + "/pdf").content == b"%PDF-A"
        assert client.get(second + "/pdf").content == b"%PDF-B"
        assert client.post(first + "/cancel").json()["parse_error_code"] == "CANCELLED"
        assert client.post(second + "/cancel").json()["parse_error_code"] == "CANCELLED"
        finish.set()
        wait_idle(client)
    with app.state.services.db.connect() as conn:
        conn.execute("UPDATE papers SET parse_status='parsing' WHERE id=?", (batch["items"][0]["id"],))
        conn.execute("UPDATE papers SET parse_status='queued' WHERE id=?", (batch["items"][1]["id"],))
    monkeypatch.setattr(job_queue, "parse_pdf_document", fake_parse)
    with TestClient(app) as client:
        wait_idle(client)
        assert client.get(first + "/content").status_code == 200
        assert client.get(second + "/content").status_code == 200


def test_reparse_protects_annotations_and_keeps_previous_assets(app, monkeypatch):
    with TestClient(app) as client:
        pid = upload(client, ("a.pdf", b"%PDF-A"))["items"][0]["id"]
        ref = "/api/papers/" + pid
        wait_idle(client)
        client.patch(ref, json={"title": "An edited title"})
        client.post(ref + "/highlights", json={"block_id": "b1", "start_offset": 2, "end_offset": 11, "quote": "synthetic"})

        def moved(**kw):
            doc = fake_parse(**kw)
            doc["blocks"][0]["id"] = "new-position"
            return doc

        monkeypatch.setattr(job_queue, "parse_pdf_document", moved)
        client.post(ref + "/retry")
        wait_idle(client)
        assert client.get(ref + "/annotations").json()["highlights"][0]["block_id"] == "new-position"
        assert client.get(ref).json()["title"] == "An edited title"

        def conflict(**kw):
            doc = fake_parse(**kw)
            doc["blocks"][0]["text"] = "Changed beyond recognition."
            return doc

        def crash(**kw):
            raise ValueError("Fake parser error.")

        for parser, code in [(conflict, "ANNOTATION_CONFLICT"), (crash, "REPARSE_FAILED")]:
            monkeypatch.setattr(job_queue, "parse_pdf_document", parser)
            client.post(ref + "/retry")
            wait_idle(client)
            row = client.get(ref).json()
            assert row["parse_status"] == "ready" and row["parse_error_code"] == code
            assert client.get(ref + "/content").json()["blocks"][0]["id"] == "new-position"
            assert client.get(ref + "/assets/p1-b1-demo.png").content == b"image"
            assert client.get(ref + "/annotations").json()["highlights"][0]["block_id"] == "new-position"


def test_cancelling_pending_metadata_stops_requests_but_preserves_the_worker(app, monkeypatch):
    entered = threading.Event()
    cancelled = threading.Event()

    async def lookup(client, arxiv_id):
        if not entered.is_set():
            entered.set()
            try:
                await asyncio.sleep(60)
            finally:
                cancelled.set()
        return {"title": "Next paper", "authors": ["A. Author"], "year": 2025, "venue": "ACL"}

    monkeypatch.setattr(metadata_enricher, "lookup_arxiv", lookup)
    with TestClient(app) as client:
        batch = upload(client, ("a.pdf", b"%PDF-A"), ("b.pdf", b"%PDF-B"), online_metadata="true")
        first, second = ["/api/papers/" + p["id"] for p in batch["items"]]
        assert entered.wait(5)
        assert client.post(first + "/cancel").json()["parse_status"] == "ready"
        assert cancelled.wait(5)
        wait_idle(client)
        assert client.get(first).json()["title"] == "A synthetic local paper"
        assert client.get(second).json()["title"] == "Next paper"


def test_delete_mid_parse_closes_pdf_handle_and_ignores_late_progress(app, monkeypatch):
    opened = threading.Event()
    release = threading.Event()

    def held(**kw):
        with kw["pdf_path"].open("rb"):
            opened.set()
            assert release.wait(5)
            kw["on_progress"](50)
        return fake_parse(**kw)

    monkeypatch.setattr(job_queue, "parse_pdf_document", held)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=1) as executor:
        pid = upload(client, ("a.pdf", b"%PDF-A"))["items"][0]["id"]
        ref = "/api/papers/" + pid
        assert opened.wait(5)
        deletion = executor.submit(client.delete, ref)
        wait_until(lambda: client.get(ref).status_code == 404)
        release.set()
        assert deletion.result(timeout=5).status_code == 200
        assert not app.state.services.config.paper_dir(pid).exists()
        assert client.get(ref + "/content").status_code == 404


def test_adjacent_tables_each_get_one_caption():
    # BERT (ACL N19-1423), p. 7: the first caption is physically closer to the second table.
    def block(label, coords, text=""):
        return {
            "type": "asset" if label == "table" else "paragraph", "_label": label, "text": text,
            "_box": NormBox(*(n / 1000 for n in coords)), "asset_label": label,
        }

    blocks = [
        block("table", [135, 73, 473, 278]),
        block("figure_title", [114, 296, 490, 341], "Table 2: SQuAD 1.1"),
        block("table", [132, 354, 475, 512]),
        block("figure_title", [114, 529, 491, 560], "Table 3: SQuAD 2.0"),
        block("table", [579, 74, 817, 198]),
        block("figure_title", [509, 210, 885, 253], "Table 4: SWAG"),
    ]
    assert [b["caption"] for b in pair_captions(blocks)] == [
        "Table 2: SQuAD 1.1", "Table 3: SQuAD 2.0", "Table 4: SWAG",
    ]
