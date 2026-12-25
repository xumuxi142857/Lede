from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from lede.config import AppConfig
from lede.db import Database, utc_now
from lede.main import create_app


def _make_app(tmp_path: Path):
    cfg = AppConfig(
        host="127.0.0.1",
        port=0,
        data_dir=tmp_path,
        layout_model_env_path="",
        max_upload_bytes=20 * 1024 * 1024,
    )
    app = create_app(cfg)
    return app, cfg


def _seed_paper(
    db: Database,
    cfg: AppConfig,
    paper_id: str,
    *,
    title: str,
    first_author: str = "Alice Smith",
    venue: str = "ACL",
    venue_short: str = "ACL",
    year: int | None = 2026,
    card: dict | None = None,
) -> None:
    now = utc_now()
    pdir = cfg.paper_dir(paper_id)
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "source.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
    (pdir / "blocks.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "coord_space": "normalized_1000",
                "page_count": 1,
                "blocks": [
                    {
                        "id": "b_1",
                        "type": "paragraph",
                        "text": "Existing event hiding methods drop hidden facts and degrade reasoning.",
                        "page_idx": 0,
                        "bbox": [100, 100, 900, 200],
                        "section": "body",
                    }
                ],
                "toc": [],
                "references": [],
            }
        ),
        encoding="utf-8",
    )
    with db.connect() as conn:
        conn.execute(
            """
            INSERT INTO papers(
                id, title, authors_json, first_author, venue, venue_short, year,
                card_json, parse_status, parse_progress, page_count, pdf_filename,
                body_text, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', 100, 1, 'paper.pdf', 'body', ?, ?)
            """,
            (
                paper_id,
                title,
                json.dumps([first_author]),
                first_author,
                venue,
                venue_short,
                year,
                json.dumps(card or {}),
                now,
                now,
            ),
        )


def test_research_card_crud_highlight_archive_and_matrix_query(tmp_path: Path):
    app, cfg = _make_app(tmp_path)
    with TestClient(app) as client:
        db = app.state.services.db
        _seed_paper(db, cfg, "p_card1", title="PICTURE: Theory of Mind", venue="ACL", venue_short="ACL", year=2026)
        _seed_paper(db, cfg, "p_card2", title="PrivAct: Contextual Privacy", venue="ICML", venue_short="ICML", year=2025)

        # Partial update on card fields + one_liner
        r = client.patch(
            "/api/papers/p_card1",
            json={
                "one_liner": "Explicitly reveal lack of knowledge in CoT.",
                "card": {
                    "role": "baseline",
                    "problem": "Strict JSON event hiding hurts ToM reasoning.",
                    "method": "Reveal unknown events explicitly in free-form CoT.",
                },
            },
        )
        assert r.status_code == 200
        data = r.json()
        assert data["card"]["role"] == "baseline"
        assert data["card"]["problem"] == "Strict JSON event hiding hurts ToM reasoning."
        assert data["card"]["limitations"] == ""

        # Second partial patch preserves earlier fields
        r = client.patch(
            "/api/papers/p_card1",
            json={"card": {"limitations": "Only evaluated on text benchmarks."}},
        )
        assert r.status_code == 200
        assert r.json()["card"]["method"] == "Reveal unknown events explicitly in free-form CoT."
        assert r.json()["card"]["limitations"] == "Only evaluated on text benchmarks."

        # Archive highlight directly into a card field
        hl_res = client.post(
            "/api/papers/p_card1/highlights",
            json={
                "block_id": "b_1",
                "start_offset": 0,
                "end_offset": 42,
                "quote": "Existing event hiding methods drop hidden",
                "color": "rose",
                "style": "highlight",
                "card_field": "limitations",
            },
        )
        assert hl_res.status_code == 200
        hl = hl_res.json()
        assert hl["card_field"] == "limitations"

        # Re-tag highlight to another field
        patch_hl = client.patch(f"/api/highlights/{hl['id']}", json={"card_field": "problem"})
        assert patch_hl.status_code == 200
        assert patch_hl.json()["card_field"] == "problem"

        # Matrix query with include_card_evidence + facets + role/venue/year filtering
        mat = client.get("/api/papers", params={"include_card_evidence": "true", "role": "baseline"})
        assert mat.status_code == 200
        body = mat.json()
        assert len(body["items"]) == 1
        assert body["items"][0]["id"] == "p_card1"
        assert len(body["items"][0]["card_evidence"]["problem"]) == 1
        assert body["facets"]["venues"] == ["ACL", "ICML"]
        assert body["facets"]["years"] == [2026, 2025]
        assert body["facets"]["roles"] == ["baseline"]

        # Search hits card content (English FTS and CJK LIKE)
        s_en = client.get("/api/search", params={"q": "free-form CoT"})
        assert s_en.status_code == 200
        assert any(hit["paper"]["id"] == "p_card1" for hit in s_en.json()["items"])

        client.patch("/api/papers/p_card2", json={"card": {"limitations": "缺乏多轮交互评测集"}})
        s_zh = client.get("/api/search", params={"q": "多轮交互"})
        assert s_zh.status_code == 200
        assert any(hit["paper"]["id"] == "p_card2" for hit in s_zh.json()["items"])

        # Markdown export includes Research Card and card_field tag
        exp = client.get("/api/papers/p_card1/export")
        assert exp.status_code == 200
        assert "## Research Card" in exp.text
        assert "Reveal unknown events explicitly" in exp.text
        assert "card:problem" in exp.text


def test_collection_matrix_config_and_batch_operations(tmp_path: Path):
    app, cfg = _make_app(tmp_path)
    with TestClient(app) as client:
        db = app.state.services.db
        _seed_paper(db, cfg, "p_b1", title="Alpha Paper", first_author="Jane Doe", venue="EMNLP", venue_short="EMNLP", year=2026)
        _seed_paper(db, cfg, "p_b2", title="Beta Paper", first_author="", venue="", venue_short="", year=None)

        col = client.post("/api/collections", json={"name": "poker-ToM"}).json()
        upd = client.patch(
            f"/api/collections/{col['id']}",
            json={"matrix_config": {"columns": ["role", "problem", "method", "limitations"], "default_view": "matrix"}},
        )
        assert upd.status_code == 200
        assert upd.json()["matrix_config"]["default_view"] == "matrix"

        # Batch update collection + role + status + tags
        b_res = client.post(
            "/api/papers/batch-update",
            json={
                "paper_ids": ["p_b1", "p_b2"],
                "reading_status": "reading",
                "role": "method",
                "add_collection_id": col["id"],
                "add_tags": ["ToM", "Reasoning"],
            },
        )
        assert b_res.status_code == 200
        assert b_res.json()["updated"] == 2

        listed = client.get("/api/papers", params={"collection_id": col["id"]}).json()
        assert len(listed["items"]) == 2
        assert all(p["reading_status"] == "reading" for p in listed["items"])
        assert all(p["card"]["role"] == "method" for p in listed["items"])
        assert all("ToM" in p["tags"] for p in listed["items"])
        assert listed["facets"]["missing_metadata"] == 1

        # BibTeX export
        bib = client.post("/api/papers/export-bibtex", json={"paper_ids": ["p_b1", "p_b2"]})
        assert bib.status_code == 200
        assert bib.json()["count"] == 2
        assert "@inproceedings{doe2026alpha" in bib.json()["bibtex"]
        assert "booktitle = {EMNLP}" in bib.json()["bibtex"]
