from __future__ import annotations

import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock

import httpx
from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.main import create_app
from lede.services import metadata_enricher
from lede.services.llm_client import LLMClient
from lede.settings_store import LLMSettings


def test_offline_header_venue_year_and_authors():
    p1_raw = (
        "Proceedings of the 64th Annual Meeting of the Association for Computational Linguistics "
        "(Volume 1: Long Papers), pages 36165–36192\n"
        "July 2-7, 2026 ©2026 Association for Computational Linguistics\n"
        "PICTURE: Enhancing Theory-of-Mind in Large Language Models\n"
        "Eojin Jeon1, SangKeun Lee1,2\n"
        "1Department of Artificial Intelligence, Korea University\n"
        "Abstract\nSimulating human-like ToM..."
    )
    front = (
        "PICTURE: Enhancing Theory-of-Mind in Large Language Models\n\n"
        "Eojin Jeon1, SangKeun Lee1,2\n\n"
        "1 Department of Artificial Intelligence, Korea University\n\n"
        "Abstract\n\nSimulating human-like ToM..."
    )
    meta = asyncio.run(
        metadata_enricher.enrich_paper_metadata(
            front_matter=front,
            blocks=[{"type": "title", "text": "PICTURE: Enhancing Theory-of-Mind in Large Language Models"}],
            pdf_meta={},
            fallback_title="P0 01 PICTURE ACL2026",
            page1_raw_text=p1_raw,
            pdf_filename="P0_01_PICTURE_ACL2026.pdf",
            llm_settings=LLMSettings(api_key=""),
            llm_client=LLMClient(),
            online_metadata=False,
            llm_metadata=False,
        )
    )
    assert meta.venue_short == "ACL"
    assert meta.year == 2026
    assert meta.authors == ["Eojin Jeon", "SangKeun Lee"]
    assert meta.sources["venue"] == "file"
    assert meta.sources["year"] == "file"


def test_offline_arxiv_stamp_and_filename_weak_fallback():
    p1_raw = (
        "ARXIV PREPRINT 1\n"
        "Event Extraction in Large Language Model: A Holistic Survey\n"
        "Bobo Li, Xudong Han\n"
        "arXiv:2512.19537v1 [cs.CL] 22 Dec 2025"
    )
    meta = asyncio.run(
        metadata_enricher.enrich_paper_metadata(
            front_matter="Event Extraction in Large Language Model: A Holistic Survey\n\nBobo Li, Xudong Han\n\nAbstract\nSurvey.",
            blocks=[{"type": "title", "text": "Event Extraction in Large Language Model: A Holistic Survey"}],
            pdf_meta={},
            fallback_title="2512.19537v1",
            page1_raw_text=p1_raw,
            pdf_filename="2512.19537v1.pdf",
            llm_settings=LLMSettings(api_key=""),
            llm_client=LLMClient(),
            online_metadata=False,
            llm_metadata=False,
        )
    )
    assert meta.arxiv_id == "2512.19537v1"
    assert meta.venue_short == "arXiv"
    assert meta.year == 2025
    assert meta.authors == ["Bobo Li", "Xudong Han"]

    # Pure filename fallback when PDF page 1 has no header or arXiv stamp
    meta2 = asyncio.run(
        metadata_enricher.enrich_paper_metadata(
            front_matter="PrivAct: Contextual Privacy\n\nYuhan Cheng1 Hancheng Ye1\n\nAbstract\nText.",
            blocks=[{"type": "title", "text": "PrivAct: Contextual Privacy"}],
            pdf_meta={},
            fallback_title="P0 02 PrivAct ICML2026",
            page1_raw_text="",
            pdf_filename="P0_02_PrivAct_ICML2026.pdf",
            llm_settings=LLMSettings(api_key=""),
            llm_client=LLMClient(),
            online_metadata=False,
            llm_metadata=False,
        )
    )
    assert meta2.venue_short == "ICML"
    assert meta2.year == 2026
    assert meta2.sources["venue"] == "filename"
    assert meta2.authors == ["Yuhan Cheng", "Hancheng Ye"]


def test_openalex_and_dblp_upgrade_preprint_and_filename(monkeypatch):
    async def fake_arxiv(client, arxiv_id):
        return {
            "title": "Test-Time Reasoners Are Strategic Multiple-Choice Test-Takers",
            "authors": ["Nishant Balepur", "Rachel Rudinger"],
            "year": 2025,
            "venue": "arXiv",
            "doi": "",
            "arxiv_id": arxiv_id,
            "abstract": "",
        }

    async def fake_openalex(client, *, title, arxiv_id, doi):
        return {
            "title": title,
            "authors": ["Nishant Balepur", "Atrey Desai", "Rachel Rudinger"],
            "venue": "Proceedings of the Association for Computational Linguistics",
            "year": 2026,
            "doi": "10.18653/v1/2026.acl-short.12",
            "arxiv_id": arxiv_id,
        }

    dblp_mock = AsyncMock(return_value=None)
    s2_mock = AsyncMock(return_value=None)
    monkeypatch.setattr(metadata_enricher, "lookup_arxiv", fake_arxiv)
    monkeypatch.setattr(metadata_enricher, "lookup_openalex", fake_openalex)
    monkeypatch.setattr(metadata_enricher, "lookup_dblp", dblp_mock)
    monkeypatch.setattr(metadata_enricher, "lookup_semantic_scholar", s2_mock)

    meta = asyncio.run(
        metadata_enricher.enrich_paper_metadata(
            front_matter="Test-Time Reasoners Are Strategic Multiple-Choice Test-Takers\n\nAbstract\nText.",
            blocks=[{"type": "title", "text": "Test-Time Reasoners Are Strategic Multiple-Choice Test-Takers"}],
            pdf_meta={},
            fallback_title="2505.00001",
            pdf_filename="2505.00001.pdf",
            llm_settings=LLMSettings(api_key=""),
            llm_client=LLMClient(),
            online_metadata=True,
            llm_metadata=False,
        )
    )
    assert meta.venue_short == "ACL"
    assert meta.year == 2026
    assert meta.doi == "10.18653/v1/2026.acl-short.12"
    assert meta.authors == ["Nishant Balepur", "Atrey Desai", "Rachel Rudinger"]
    # Already resolved formal venue + year + authors via OpenAlex -> no extra calls needed
    dblp_mock.assert_not_awaited()
    s2_mock.assert_not_awaited()


def test_metadata_settings_and_zotero_seed_import(tmp_path: Path, monkeypatch):
    cfg = AppConfig("127.0.0.1", 0, tmp_path / "data", "", 10 * 1024 * 1024)
    app = create_app(cfg, frontend_dist=tmp_path / "no_dist")
    with TestClient(app) as client:
        s0 = client.get("/api/settings").json()
        assert s0["metadata"] == {"auto_online_metadata": True, "auto_llm_metadata": False}

        s1 = client.put("/api/settings", json={"auto_online_metadata": False, "auto_llm_metadata": True}).json()
        assert s1["metadata"] == {"auto_online_metadata": False, "auto_llm_metadata": True}

        # Upload PDF with zotero_meta seed (disable queue processing via stubbed model)
        z_seed = [{
            "title": "Seeded Zotero Paper",
            "authors": ["Ada Lovelace", "Alan Turing"],
            "venue": "International Conference on Machine Learning",
            "year": 2026,
            "doi": "10.1000/test",
            "tags": ["ToM", "Zotero"],
        }]
        monkeypatch.setattr(app.state.services.job_queue, "enqueue", lambda *a, **kw: None)
        resp = client.post(
            "/api/papers/upload",
            files=[("files", ("z.pdf", b"%PDF-1.4\n%%EOF\n", "application/pdf"))],
            data={"zotero_meta": json.dumps(z_seed)},
        )
        assert resp.status_code == 200
        item = resp.json()["items"][0]
        assert item["title"] == "Seeded Zotero Paper"
        assert item["first_author"] == "Ada Lovelace"
        assert item["venue_short"] == "ICML"
        assert item["year"] == 2026
        assert item["doi"] == "10.1000/test"
        assert set(item["tags"]) == {"ToM", "Zotero"}
