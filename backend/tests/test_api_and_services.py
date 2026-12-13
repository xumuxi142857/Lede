from __future__ import annotations

import asyncio
import logging
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lede.config import AppConfig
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
        assert "mastered" not in v  # intentionally omitted from Lede's minimal vocab model
        endpoint = "/api/vocab/" + v["id"]
        assert client.patch(endpoint, json={"meaning": "  "}).status_code == 422
        assert client.patch(endpoint, json={"meaning": " 语音韵律 "}).status_code == 200
        edited = client.get("/api/vocab", params={"q": "语音", "sort": "alpha"}).json()["items"]
        assert edited == [{**v, "meaning": "语音韵律"}]
        assert client.get("/api/vocab", params={"q": "%"}).json()["total"] == 0
        assert client.patch("/api/vocab/missing", json={"meaning": "x"}).status_code == 404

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
        # Original secret and local model file untouched
        assert app.state.services.settings_store.load().llm.api_key == secret
        assert (cfg.models_dir / "dummy.onnx").read_bytes() == b"model-data"

    assert secret not in caplog.text
