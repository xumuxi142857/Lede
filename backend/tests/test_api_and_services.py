from __future__ import annotations

import asyncio
import logging
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.db import Database
from lede.main import create_app
from lede.services.llm_client import (
    LLMClient,
    SelectionTranslationPayload,
    WordTranslationPayload,
    extract_json_object,
    normalize_chat_url,
)
from lede.services.metadata_enricher import EnrichedMetadata, enrich_paper_metadata
from lede.services.venues import derive_venue_short
from lede.settings_store import LLMSettings


def _make_config(tmp_path: Path) -> AppConfig:
    return AppConfig(
        host="127.0.0.1",
        port=8421,
        data_dir=tmp_path / "data",
        layout_model_env_path="",
        max_upload_bytes=10 * 1024 * 1024,
    )


def test_upgrade_062_preserves_word_and_reading_position(tmp_path: Path):
    db = Database(tmp_path / "legacy.db")
    db.init_schema()
    with db.connect() as conn:
        conn.execute("ALTER TABLE vocab_entries DROP COLUMN mastery")
        conn.execute("ALTER TABLE vocab_entries DROP COLUMN note")
        conn.execute("ALTER TABLE vocab_entries DROP COLUMN kind")
        conn.execute("ALTER TABLE highlights DROP COLUMN style")
        conn.execute("ALTER TABLE papers DROP COLUMN last_read_excerpt")
        conn.execute(
            "INSERT INTO papers(id, title, last_block_id, created_at, updated_at) VALUES ('p', 'Test', 'b', '', '')"
        )
        conn.execute(
            "INSERT INTO vocab_entries(id, paper_id, block_id, start_offset, end_offset, term, meaning, "
            "source_sentence, created_at) VALUES ('v', 'p', 'b', 2, 7, 'trace', '记录', 'A trace.', '')"
        )
    db.init_schema()
    db.init_schema()
    with db.connect() as conn:
        record = conn.execute("SELECT id, mastery, meaning, start_offset FROM vocab_entries").fetchone()
        assert tuple(record) == ("v", "new", "记录", 2)
        assert tuple(conn.execute("SELECT kind, note FROM vocab_entries").fetchone()) == ("word", "")
        assert "style" in {r[1] for r in conn.execute("PRAGMA table_info(highlights)")}
        assert tuple(conn.execute("SELECT last_block_id, last_read_excerpt FROM papers").fetchone()) == ("b", "")


def test_spa_entry_points_do_not_cache_the_previous_build(tmp_path: Path):
    dist = tmp_path / "frontend"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text('<script src="/assets/index-new.js"></script>', encoding="utf-8")
    (dist / "assets" / "index-new.js").write_text("new", encoding="utf-8")
    with TestClient(create_app(_make_config(tmp_path), frontend_dist=dist)) as client:
        for route in ("/", "/?v=0.6.2", "/index.html", "/vocab?paper=abc", "/papers/abc"):
            response = client.get(route)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "no-store"
            assert "index-new.js" in response.text
        asset = client.get("/assets/index-new.js")
        assert asset.text == "new"
        assert "no-store" not in asset.headers.get("cache-control", "")
        assert client.get("/api/missing").status_code == 404


def test_normalize_chat_url_and_json_stripping():
    assert normalize_chat_url("https://api.deepseek.com") == "https://api.deepseek.com/v1/chat/completions"
    assert normalize_chat_url("https://api.deepseek.com/v1/") == "https://api.deepseek.com/v1/chat/completions"
    assert normalize_chat_url("https://open.bigmodel.cn/api/paas/v4") == "https://open.bigmodel.cn/api/paas/v4/chat/completions"
    assert normalize_chat_url("http://localhost:11434/v1/chat/completions") == "http://localhost:11434/v1/chat/completions"

    raw = '<think>internal reasoning about sentiment</think>\n```json\n{"meaning": "缓解", "pos": "v."}\n```'
    assert extract_json_object(raw) == {"meaning": "缓解", "pos": "v."}


def test_venue_abbreviation_and_metadata_timeout_preserves_existing():
    assert derive_venue_short("Proceedings of the 63rd Annual Meeting of the Association for Computational Linguistics") == "ACL"
    assert derive_venue_short("IEEE Transactions on Affective Computing") == "T-AFFC"
    assert derive_venue_short("Findings of EMNLP 2024") == "EMNLP Findings"

    class _SlowLLM(LLMClient):
        async def extract_metadata(self, settings, front_matter, pdf_meta):
            await asyncio.sleep(5)
            raise AssertionError("should time out")

    existing = EnrichedMetadata(
        title="Manual Kept Title",
        authors=["Alice Smith"],
        venue="ACL",
        year=2025,
        sources={"title": "manual", "authors": "manual", "venue": "manual", "year": "manual"},
    )
    res = asyncio.run(
        enrich_paper_metadata(
            front_matter="ignored",
            blocks=[],
            pdf_meta={},
            fallback_title="fallback",
            llm_settings=LLMSettings(api_key="sk-secret-value", model="demo"),
            llm_client=_SlowLLM(),
            existing=existing,
            budget_seconds=0.05,
        )
    )
    assert res.title == "Manual Kept Title"
    assert res.venue_short == "ACL"


def test_end_to_end_api_collections_translate_cache_vocab_search_and_backup(tmp_path: Path, caplog):
    cfg = _make_config(tmp_path)
    app = create_app(cfg, frontend_dist=tmp_path / "no-dist")
    calls = {"word": 0, "selection": 0}

    class _FakeLLM(LLMClient):
        async def translate_word(self, settings, *, word, sentence):
            calls["word"] += 1
            return WordTranslationPayload(
                lemma=word.lower(),
                phonetic="/ˈproʊ.zə.di/",
                pos="n.",
                meaning="韵律，语调特征",
                note="语音情感分析常用词",
            )

        async def translate_selection(self, settings, *, text, context=""):
            calls["selection"] += 1
            return SelectionTranslationPayload(translation="测试句译结果。", note="")

    app.state.services.llm_client = _FakeLLM()
    app.state.services.job_queue.llm_client = _FakeLLM()

    with caplog.at_level(logging.INFO), TestClient(app) as client:
        # Settings redact secrets cleanly and isolate keys across cc-switch provider presets
        secret = "sk-lede-super-secret-1234567890"
        qwen_secret = "sk-qwen-another-secret-9876543210"
        r = client.put(
            "/api/settings",
            json={"active_provider": "deepseek", "llm_api_key": secret, "llm_model": "deepseek-chat"},
        )
        assert r.status_code == 200
        assert r.json()["active_provider"] == "deepseek"
        assert r.json()["llm"]["has_api_key"] is True
        assert secret not in r.text

        rq = client.put(
            "/api/settings",
            json={"active_provider": "qwen", "llm_api_key": qwen_secret, "llm_model": "qwen-plus"},
        )
        assert rq.status_code == 200
        assert rq.json()["active_provider"] == "qwen"
        assert qwen_secret not in rq.text
        assert secret not in rq.text

        # Switching back to deepseek keeps its saved key intact with one click
        rback = client.put("/api/settings", json={"active_provider": "deepseek"})
        assert rback.status_code == 200
        assert rback.json()["llm"]["model"] == "deepseek-chat"
        assert app.state.services.settings_store.load().llm.api_key == secret
        assert app.state.services.settings_store.get_provider_profile("qwen").api_key == qwen_secret

        # Load sample paper & test pre-cached demo word
        sample = client.post("/api/papers/load-sample").json()["paper"]
        pid = sample["id"]
        cached = client.post(
            "/api/translate/word",
            json={
                "paper_id": pid,
                "word": "mitigate",
                "sentence": "To mitigate destructive interference when a speaker turns away from the camera or talks over background noise, DCMG estimates per-modality reliability weights before aggregation.",
            },
        )
        assert cached.status_code == 200
        assert cached.json()["cached"] is True
        assert calls["word"] == 0

        # Live word translation caches subsequent identical lookup
        w1 = client.post("/api/translate/word", json={"paper_id": pid, "word": "prosody", "sentence": "Vocal prosody helps."})
        w2 = client.post("/api/translate/word", json={"paper_id": pid, "word": "prosody", "sentence": "Vocal prosody helps."})
        assert w1.status_code == 200 and w1.json()["cached"] is False
        assert w2.status_code == 200 and w2.json()["cached"] is True
        assert calls["word"] == 1

        # Guardrail against full-text translation (> 1800 chars rejected with 422)
        too_long = client.post("/api/translate/selection", json={"paper_id": pid, "text": "word " * 450})
        assert too_long.status_code == 422

        # Nested collections & aggregation
        parent = client.post("/api/collections", json={"name": "Multimodal"}).json()
        child = client.post("/api/collections", json={"name": "Missing Modality", "parent_id": parent["id"]}).json()
        client.patch(f"/api/papers/{pid}", json={"collection_ids": [child["id"]], "reading_status": "unread"})
        listed_parent = client.get(f"/api/papers?collection_id={parent['id']}").json()["items"]
        assert [p["id"] for p in listed_parent] == [pid]

        # Scroll ratio >= 0.10 promotes unread -> reading; done stays done
        assert client.patch(f"/api/papers/{pid}", json={"scroll_ratio": 0.25}).json()["reading_status"] == "reading"
        assert client.patch(f"/api/papers/{pid}", json={"reading_status": "done"}).json()["reading_status"] == "done"
        assert client.patch(f"/api/papers/{pid}", json={"scroll_ratio": 0.40}).json()["reading_status"] == "done"

        # Only the resume card needs a short preview, never the entire library list.
        assert client.get("/api/papers").json()["continue_reading"] is None  # finished papers stay hidden
        cue = {
            "reading_status": "reading", "last_block_id": "p1-b2",
            "scroll_ratio": 0.3, "last_read_excerpt": "p. 1 · A trace.",
        }
        assert client.patch(f"/api/papers/{pid}", json=cue).status_code == 200
        library = client.get("/api/papers").json()
        assert library["continue_reading"]["last_read_excerpt"] == cue["last_read_excerpt"]
        assert "last_read_excerpt" not in library["items"][0]

        # Highlight, pinned translation, vocab & exports
        hl = client.post(
            f"/api/papers/{pid}/highlights",
            json={"block_id": "p1-b2", "start_offset": 0, "end_offset": 20, "quote": "Understanding human", "color": "sage", "comment": "key phrasing"},
        ).json()
        assert hl["color"] == "sage"
        v = client.post(
            "/api/vocab",
            json={
                "paper_id": pid,
                "block_id": "p1-b2",
                "start_offset": 100,
                "end_offset": 107,
                "term": "prosody",
                "phonetic": "/ˈproʊ.zə.di/",
                "pos": "n.",
                "meaning": "韵律，语调特征",
                "source_sentence": "Vocal prosody helps.",
            },
        ).json()
        assert v["mastery"] == "new"
        endpoint = "/api/vocab/" + v["id"]
        assert client.patch(endpoint, json={"meaning": "  "}).status_code == 422
        assert client.patch(endpoint, json={"meaning": " 语音韵律 "}).status_code == 200
        edited = client.get("/api/vocab", params={"q": "语音", "sort": "alpha"}).json()["items"]
        assert edited == [{**v, "meaning": "语音韵律"}]
        assert client.get("/api/vocab", params={"q": "%"}).json()["total"] == 0
        assert client.patch("/api/vocab/missing", json={"meaning": "x"}).status_code == 404

        assert client.patch(endpoint + "/mastery", json={"mastery": "invalid"}).status_code == 422
        assert client.patch(endpoint + "/mastery", json={"mastery": "learning"}).status_code == 200
        assert client.get("/api/vocab?mastery=new").json()["total"] == 0
        assert client.get("/api/vocab?mastery=learning").json()["items"][0]["meaning"] == "语音韵律"
        assert "语音韵律" not in client.get("/api/vocab/export?mastery=new").text
        csv_resp = client.get("/api/vocab/export?format=csv")
        assert csv_resp.status_code == 200
        assert csv_resp.content.startswith(b"\xef\xbb\xbf")  # UTF-8 BOM for Windows Excel
        assert "语音韵律".encode("utf-8") in csv_resp.content

        md_resp = client.get(f"/api/papers/{pid}/export")
        assert md_resp.status_code == 200
        assert "key phrasing" in md_resp.text

        # Cross-paper FTS5 search matches body & highlight comment & CJK takeaway
        assert len(client.get("/api/search?q=disentanglement").json()["items"]) == 1
        assert len(client.get("/api/search?q=phrasing").json()["items"]) == 1
        assert len(client.get("/api/search?q=解耦").json()["items"]) == 1

        # Backup zip excludes settings.json and models/, and restore preserves stored API key
        (cfg.models_dir / "dummy.onnx").write_bytes(b"model-data")
        backup_bytes = client.get("/api/backup/export").content
        backup_file = tmp_path / "snap.zip"
        backup_file.write_bytes(backup_bytes)
        with zipfile.ZipFile(backup_file, "r") as zf:
            names = zf.namelist()
            assert "lede.db" in names
            assert "settings.json" not in names
            assert not any(n.startswith("models/") for n in names)

        client.delete(f"/api/papers/{pid}")
        assert client.get("/api/papers").json()["counts"]["total"] == 0

        restore = client.post("/api/backup/restore", files={"file": ("snap.zip", backup_bytes, "application/zip")})
        assert restore.status_code == 200
        assert restore.json()["papers"] == 1
        assert client.get("/api/papers").json()["counts"]["total"] == 1
        assert client.get("/api/vocab").json()["total"] == 1
        assert client.get("/api/vocab").json()["items"][0]["mastery"] == "learning"
        # Original secret and local model file untouched
        assert app.state.services.settings_store.load().llm.api_key == secret
        assert (cfg.models_dir / "dummy.onnx").read_bytes() == b"model-data"

    assert secret not in caplog.text


def test_ollama_presets_are_not_user_configuration(tmp_path: Path):
    app = create_app(_make_config(tmp_path), frontend_dist=tmp_path / "no-dist")
    with TestClient(app) as client:
        def ollama():
            return next(item for item in client.get("/api/settings").json()["providers"] if item["id"] == "ollama")

        defaults = ollama()
        assert defaults["base_url"] and defaults["model"] and not defaults["configured"]
        client.put("/api/settings", json={"active_provider": "ollama"})
        assert not ollama()["configured"]
        client.put("/api/settings", json={"provider_id": "ollama", "llm_model": defaults["model"],
                                          "llm_base_url": defaults["base_url"]})
        assert ollama()["configured"]
        client.put("/api/settings", json={"provider_id": "ollama", "llm_model": " "})
        assert not ollama()["configured"]


def test_saved_expressions_notes_and_marks(tmp_path: Path):
    app = create_app(_make_config(tmp_path), frontend_dist=tmp_path / "no-dist")
    with TestClient(app) as client:
        with app.state.services.db.connect() as conn:
            conn.execute("INSERT INTO papers(id,title,created_at,updated_at) VALUES ('p','Study','','')")
        anchor = {"block_id": "b1", "start_offset": 0, "end_offset": 11}
        payload = {**anchor, "paper_id": "p", "kind": "expression", "term": "In light of",
                   "source_sentence": "In light of recent evidence, we reconsider."}
        entry = client.post("/api/vocab", json=payload).json()
        assert entry["meaning"] == entry["note"] == ""
        path = "/api/vocab/" + entry["id"]
        assert client.patch(path + "/note", json={"note": "  引出依据\n例句  "}).is_success
        assert client.patch(path, json={"meaning": "鉴于"}).is_success
        again = client.post("/api/vocab", json={**payload, "meaning": "ignored"}).json()
        assert (again["id"], again["meaning"], again["note"]) == (entry["id"], "鉴于", "引出依据\n例句")
        assert client.get("/api/vocab?kind=word").json()["total"] == 0
        assert client.get("/api/vocab", params={"q":"引出依据", "kind":"expression"}).json()["total"] == 1
        assert client.get("/api/vocab?kind=unknown").status_code == 422
        for fmt in ("csv", "md"):
            data = client.get("/api/vocab/export?kind=expression&format=" + fmt).content.decode("utf-8-sig")
            assert "expression" in data and "引出依据" in data
            assert "引出依据" not in client.get("/api/vocab/export?kind=word&format=" + fmt).text
        assert client.patch(path + "/note", json={"note": ""}).is_success
        assert client.get("/api/vocab").json()["items"][0]["note"] == ""
        mark = client.post("/api/papers/p/highlights", json={**anchor, "quote": "In light of", "style": "underline"}).json()
        assert mark["style"] == "underline"
        url = "/api/highlights/" + mark["id"]
        assert client.patch(url, json={"style": "wavy", "comment": "verify"}).is_success
        assert client.patch(url, json={"color": "rose"}).json()["style"] == "wavy"
        assert client.patch(url, json={"style": "bad"}).status_code == 422
        assert "wavy" in client.get("/api/papers/p/export").text
