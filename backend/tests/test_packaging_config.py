from __future__ import annotations

import hashlib
import io
import json
import runpy
import urllib.request
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from lede import config as app_config
from lede.main import create_app
from lede.services.model_manager import ModelManager, ModelSpec


def test_launcher_bypasses_cached_root_without_changing_runtime_origin(tmp_path, monkeypatch):
    launcher = Path(__file__).resolve().parents[2] / "packaging" / "windows" / "launcher.py"
    entry = runpy.run_path(str(launcher))
    origin = "http://127.0.0.1:8421"
    build_url = entry["_ui_url"]
    assert build_url(origin + "/") == f"{origin}/?v={entry['__version__']}"
    monkeypatch.setitem(build_url.__globals__, "__version__", "1.2.3")
    entry["_write_runtime"](tmp_path, origin, 8421, tmp_path, mode="browser")
    requests = []
    opened = []

    def health(url, timeout):
        requests.append(url)
        return {"ok": True}

    monkeypatch.setitem(build_url.__globals__, "_http_get_json", health)
    monkeypatch.setattr(entry["webbrowser"], "open", opened.append)
    assert entry["_activate_running_instance"](tmp_path)
    assert requests == [origin + "/api/health"]
    assert opened == [origin + "/?v=1.2.3"]


def test_desktop_download_preserves_existing_backup_on_interruption(tmp_path, monkeypatch):
    launcher = Path(__file__).resolve().parents[2] / "packaging" / "windows" / "launcher.py"
    bridge_factory = runpy.run_path(str(launcher))["_make_desktop_bridge"]
    target = tmp_path / "旧备份.zip"
    target.write_bytes(b"previous")
    window = SimpleNamespace(create_file_dialog=lambda *args, **kwargs: [str(target)])
    bridge = bridge_factory(8421, lambda: window, SimpleNamespace(SAVE_DIALOG=1))
    url = "http://127.0.0.1:8421/api/backup/export"

    class Response(io.BytesIO):
        headers = {"Content-Length": "8"}

        def read(self, size=-1):
            assert 0 < size <= 1024 * 1024
            return super().read(size)

    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **kw: Response(b"oops"))
    assert not bridge.save_download(url)["ok"]
    assert target.read_bytes() == b"previous"
    assert list(tmp_path.iterdir()) == [target]
    monkeypatch.setattr(urllib.request, "urlopen", lambda *a, **kw: Response(b"complete"))
    assert bridge.save_download(url)["ok"]
    assert target.read_bytes() == b"complete"


def test_resolve_data_dir_precedence_in_frozen_mode(tmp_path: Path, monkeypatch) -> None:
    exec_dir = tmp_path / "app"
    state_dir = tmp_path / "localappdata" / "Lede"
    exec_dir.mkdir(parents=True)
    state_dir.mkdir(parents=True)

    monkeypatch.delenv("LEDE_DATA_DIR", raising=False)
    monkeypatch.setattr(app_config, "is_frozen", lambda: True)
    monkeypatch.setattr(app_config, "get_exec_dir", lambda: exec_dir)
    monkeypatch.setattr(app_config, "get_state_dir", lambda: state_dir)
    monkeypatch.setattr(app_config, "is_portable", lambda: False)

    # 1. Default frozen path under state_dir/data
    path, source = app_config.resolve_data_dir()
    assert path == (state_dir / "data").resolve()
    assert source == "default"

    # 2. Portable marker switches default to <exec_dir>/data
    monkeypatch.setattr(app_config, "is_portable", lambda: True)
    path, source = app_config.resolve_data_dir()
    assert path == (exec_dir / "data").resolve()
    assert source == "portable"

    # 3. launcher.json (including UTF-8 BOM and Unicode characters) overrides default/portable
    custom_dir = tmp_path / "论文库" / "我的数据"
    cfg_file = state_dir / "launcher.json"
    cfg_file.write_text(json.dumps({"data_dir": str(custom_dir)}, ensure_ascii=True), encoding="utf-8-sig")
    path, source = app_config.resolve_data_dir()
    assert path == custom_dir.resolve()
    assert source == "launcher"

    # 4. LEDE_DATA_DIR environment variable always takes precedence
    env_dir = tmp_path / "from_env"
    monkeypatch.setenv("LEDE_DATA_DIR", str(env_dir))
    path, source = app_config.resolve_data_dir()
    assert path == env_dir.resolve()
    assert source == "env"


def test_model_manager_uses_bundled_model_fallback(tmp_path: Path) -> None:
    payload = b"fake-onnx-model-bytes-for-test"
    spec = ModelSpec(
        name="TestModel",
        repository="example/repo",
        revision="abc123",
        filename="model.onnx",
        expected_bytes=len(payload),
        sha256=hashlib.sha256(payload).hexdigest(),
    )
    user_models = tmp_path / "user_data" / "models"
    bundled_models = tmp_path / "bundle" / "models"
    bundled_models.mkdir(parents=True)
    bundled_file = bundled_models / spec.local_filename
    bundled_file.write_bytes(payload)

    mgr = ModelManager(models_dir=user_models, bundled_models_dir=bundled_models, spec=spec)
    assert mgr.get_status()["state"] == "ready"
    found = mgr.find_ready_model(verify_hash=True)
    assert found == bundled_file


def test_change_data_dir_api_copies_library_safely(tmp_path: Path, monkeypatch) -> None:
    state_dir = tmp_path / "state"
    active_dir = tmp_path / "active"
    target_dir = tmp_path / "新目录" / "library"
    nested_dir = active_dir / "sub"
    existing_lib = tmp_path / "existing"
    existing_lib.mkdir(parents=True)
    (existing_lib / "lede.db").write_bytes(b"placeholder")

    monkeypatch.delenv("LEDE_DATA_DIR", raising=False)
    monkeypatch.setattr(app_config, "get_state_dir", lambda: state_dir)

    cfg = app_config.AppConfig(
        host="127.0.0.1",
        port=8421,
        data_dir=active_dir,
        layout_model_env_path="",
        max_upload_bytes=10 * 1024 * 1024,
        bundled_models_dir=tmp_path / "no_models",
        data_dir_source="default",
    )
    app = create_app(cfg, frontend_dist=tmp_path / "no_dist")

    with TestClient(app) as client:
        # Locked when running from source
        monkeypatch.setattr(app_config, "is_frozen", lambda: False)
        resp = client.get("/api/settings")
        assert resp.status_code == 200
        assert resp.json()["can_change_data_dir"] is False
        locked = client.post("/api/settings/data-dir", json={"path": str(target_dir), "copy_existing": True})
        assert locked.status_code == 400

        # Seed a settings file and sample paper asset in active_dir
        (active_dir / "settings.json").write_text('{"active_provider":"deepseek"}', encoding="utf-8")
        paper_dir = active_dir / "papers" / "p_demo"
        paper_dir.mkdir(parents=True)
        (paper_dir / "source.pdf").write_bytes(b"%PDF-1.4\n")

        monkeypatch.setattr(app_config, "is_frozen", lambda: True)

        # Reject nested copy
        nested = client.post("/api/settings/data-dir", json={"path": str(nested_dir), "copy_existing": True})
        assert nested.status_code == 400

        # Reject clobbering existing library when copy_existing=True
        conflict = client.post("/api/settings/data-dir", json={"path": str(existing_lib), "copy_existing": True})
        assert conflict.status_code == 409

        # Copy cleanly to a fresh Unicode path
        moved = client.post("/api/settings/data-dir", json={"path": str(target_dir), "copy_existing": True})
        assert moved.status_code == 200
        body = moved.json()
        assert body["data_dir"] == str(active_dir.resolve())
        assert body["pending_data_dir"] == str(target_dir.resolve())
        # No premature snapshot. Notes written after scheduling must follow the migration.
        assert not (target_dir / "lede.db").exists()
        with app.state.services.db.connect() as conn:
            conn.execute("INSERT INTO collections (id, name, note_md, created_at) VALUES ('a','A','late note','now')")
        assert app_config.resolve_data_dir() == (target_dir.resolve(), "launcher")
        assert app_config.resolve_data_dir() == (target_dir.resolve(), "launcher")
        from lede.db import Database
        with Database(target_dir / "lede.db").connect() as conn:
            assert conn.execute("SELECT note_md FROM collections WHERE id='a'").fetchone()[0] == "late note"
        assert (target_dir / "lede.db").is_file()
        assert (target_dir / "settings.json").is_file()
        assert (target_dir / "papers" / "p_demo" / "source.pdf").read_bytes() == b"%PDF-1.4\n"
        # Source directory remains intact
        assert (active_dir / "lede.db").is_file()

        # Switch without copying onto an existing library succeeds without overwriting it
        switched = client.post("/api/settings/data-dir", json={"path": str(existing_lib), "copy_existing": False})
        assert switched.status_code == 200
        assert switched.json()["pending_data_dir"] == str(existing_lib.resolve())
        assert (existing_lib / "lede.db").read_bytes() == b"placeholder"


def test_update_version_comparison_and_asset_selection() -> None:
    from lede.services.update_checker import _pick_download_asset, is_newer_version

    assert is_newer_version("v0.2.0", "0.1.0") is True
    assert is_newer_version("v0.10.0", "0.2.9") is True
    assert is_newer_version("0.1.0", "0.1.0-beta.1") is True
    assert is_newer_version("0.1.0-beta.2", "0.1.0") is False
    assert is_newer_version("v0.1.0", "0.1.0") is False

    assets = [
        {"name": "Lede-Setup-0.2.0-win64.exe", "browser_download_url": "https://example.com/setup.exe"},
        {"name": "Lede-Portable-0.2.0-win64.zip", "browser_download_url": "https://example.com/portable.zip"},
        {"name": "Lede-0.2.0-macos-arm64.dmg", "browser_download_url": "https://example.com/app.dmg"},
        {"name": "insecure-setup.exe", "browser_download_url": "http://example.com/bad.exe"},
    ]
    url_setup, _ = _pick_download_asset(assets, platform_name="win32", portable=False, fallback_url="https://fallback")
    url_port, _ = _pick_download_asset(assets, platform_name="win32", portable=True, fallback_url="https://fallback")
    url_mac, _ = _pick_download_asset(assets, platform_name="darwin", portable=False, fallback_url="https://fallback")
    url_bad, _ = _pick_download_asset([assets[3]], platform_name="win32", portable=False, fallback_url="https://fallback")
    assert url_setup == "https://example.com/setup.exe"
    assert url_port == "https://example.com/portable.zip"
    assert url_mac == "https://example.com/app.dmg"
    assert url_bad == "https://fallback"


def test_paper_list_exposes_note_excerpt_and_child_counts(tmp_path: Path) -> None:
    cfg = app_config.AppConfig(
        host="127.0.0.1",
        port=8421,
        data_dir=tmp_path / "data",
        layout_model_env_path="",
        max_upload_bytes=10 * 1024 * 1024,
        bundled_models_dir=tmp_path / "no_models",
    )
    app = create_app(cfg, frontend_dist=tmp_path / "no_dist")
    with TestClient(app) as client:
        loaded = client.post("/api/papers/load-sample")
        assert loaded.status_code in (200, 201)
        paper_id = client.get("/api/papers").json()["items"][0]["id"]

        upd = client.patch(
            f"/api/papers/{paper_id}",
            json={"note_md": "## 核心想法\n- 用 **仿生词首** 降低扫视负担"},
        )
        assert upd.status_code == 200
        hl = client.post(
            f"/api/papers/{paper_id}/highlights",
            json={"block_id": "p1-b1", "start_offset": 0, "end_offset": 5, "quote": "Hello", "color": "amber"},
        )
        assert hl.status_code in (200, 201)
        vb = client.post(
            "/api/vocab",
            json={
                "paper_id": paper_id,
                "block_id": "p1-b1",
                "start_offset": 0,
                "end_offset": 5,
                "term": "Hello",
                "meaning": "你好",
                "source_sentence": "Hello world.",
            },
        )
        assert vb.status_code in (200, 201)

        items = client.get("/api/papers").json()["items"]
        target = next(p for p in items if p["id"] == paper_id)
        assert target["has_note"] is True
        assert target["note_excerpt"] == "核心想法"
        assert target["highlight_count"] == 1
        assert target["vocab_count"] == 1


def test_v03_collections_color_note_links_and_composable_filters(tmp_path: Path) -> None:
    cfg = app_config.AppConfig(
        host="127.0.0.1",
        port=8421,
        data_dir=tmp_path / "data",
        layout_model_env_path="",
        max_upload_bytes=10 * 1024 * 1024,
        bundled_models_dir=tmp_path / "no_models",
    )
    app = create_app(cfg, frontend_dist=tmp_path / "no_dist")
    with TestClient(app) as client:
        client.post("/api/papers/load-sample")
        paper_id = client.get("/api/papers").json()["items"][0]["id"]

        # Clear sample paper's pre-assigned collection to verify uncategorized filtering
        client.patch(f"/api/papers/{paper_id}", json={"collection_ids": []})
        uncat = client.get("/api/papers?uncategorized=true").json()
        assert len(uncat["items"]) == 1
        assert uncat["counts"]["uncategorized"] == 1

        # Create collection with color, update its topic note, link paper
        col = client.post("/api/collections", json={"name": "多模态情感", "color": "sage"}).json()
        assert col["color"] == "sage"
        upd_col = client.patch(
            f"/api/collections/{col['id']}",
            json={"note_md": "## 对比\n- DCMG vs MISA", "color": "teal"},
        ).json()
        assert upd_col["color"] == "teal"
        assert upd_col["has_note"] is True

        added = client.post(f"/api/collections/{col['id']}/papers/{paper_id}")
        assert added.status_code == 200
        assert client.get("/api/papers?uncategorized=true").json()["items"] == []

        # Composable collection + status + starred filtering
        client.patch(f"/api/papers/{paper_id}", json={"reading_status": "reading", "starred": True})
        filtered_hit = client.get(
            f"/api/papers?collection_id={col['id']}&status=reading&starred=true"
        ).json()["items"]
        assert len(filtered_hit) == 1
        filtered_miss = client.get(
            f"/api/papers?collection_id={col['id']}&status=done"
        ).json()["items"]
        assert filtered_miss == []

        # Removing from collection preserves the paper itself
        removed = client.delete(f"/api/collections/{col['id']}/papers/{paper_id}")
        assert removed.status_code == 200
        assert len(client.get("/api/papers?uncategorized=true").json()["items"]) == 1


def test_v03_duplicate_pdf_detection_and_arxiv_parser(tmp_path: Path) -> None:
    from lede.routers.papers import parse_arxiv_id

    assert parse_arxiv_id("2405.12345") == "2405.12345"
    assert parse_arxiv_id("arXiv:2405.12345v2") == "2405.12345v2"
    assert parse_arxiv_id("https://arxiv.org/abs/2405.12345") == "2405.12345"
    assert parse_arxiv_id("https://arxiv.org/pdf/2405.12345v1.pdf") == "2405.12345v1"
    assert parse_arxiv_id("https://arxiv.org/abs/cs/0102034") == "cs/0102034"
    assert parse_arxiv_id("https://example.com/not-arxiv") is None

    cfg = app_config.AppConfig(
        host="127.0.0.1",
        port=8421,
        data_dir=tmp_path / "data",
        layout_model_env_path="",
        max_upload_bytes=10 * 1024 * 1024,
        bundled_models_dir=tmp_path / "no_models",
    )
    app = create_app(cfg, frontend_dist=tmp_path / "no_dist")
    # Stub queue enqueue so background worker does not parse fake bytes.
    app.state.services.job_queue.enqueue = lambda _pid: None

    fake_pdf = b"%PDF-1.4\n% minimal test bytes for sha256 dedup\n"
    with TestClient(app) as client:
        first = client.post(
            "/api/papers/upload",
            files={"files": ("demo.pdf", fake_pdf, "application/pdf")},
        )
        assert first.status_code == 200
        assert len(first.json()["items"]) == 1
        assert first.json()["duplicates"] == []

        # Second identical upload returns duplicate instead of creating a copy
        second = client.post(
            "/api/papers/upload",
            files={"files": ("demo-copy.pdf", fake_pdf, "application/pdf")},
        )
        assert second.status_code == 200
        assert second.json()["items"] == []
        assert len(second.json()["duplicates"]) == 1
        assert second.json()["duplicates"][0]["existing_paper"]["id"] == first.json()["items"][0]["id"]

        # Force upload creates a separate copy when explicitly requested
        forced = client.post(
            "/api/papers/upload",
            files={"files": ("demo-copy.pdf", fake_pdf, "application/pdf")},
            data={"force": "true"},
        )
        assert forced.status_code == 200
        assert len(forced.json()["items"]) == 1
        assert forced.json()["duplicates"] == []


def test_job_queue_process_paper_reads_arxiv_id_and_completes(tmp_path: Path, monkeypatch) -> None:
    import asyncio
    import threading
    from lede.db import utc_now
    from lede.services import job_queue as jq_mod
    from lede.services import metadata_enricher
    from lede.services.metadata_enricher import EnrichedMetadata

    data_dir = tmp_path / "data"
    monkeypatch.setenv("LEDE_DATA_DIR", str(data_dir))
    app = create_app()
    services = app.state.services
    services.db.init_schema()

    # Prepare a fake ready model path so _process_paper skips network downloads
    fake_model = tmp_path / "model.onnx"
    fake_model.write_bytes(b"fake-onnx")
    monkeypatch.setattr(services.model_manager, "find_ready_model", lambda verify_hash=False: fake_model)

    def fake_parse_pdf_document(**kwargs):
        return {
            "paper_id": kwargs["paper_id"],
            "page_count": 2,
            "parser_engine": "test",
            "pdf_metadata": {"title": "PICTURE Paper"},
            "front_matter_text": "PICTURE: Enhancing Theory-of-Mind",
            "plain_text": "Sample parsed body text.",
            "blocks": [
                {
                    "id": "b_0",
                    "type": "title",
                    "page": 1,
                    "text": "PICTURE: Enhancing Theory-of-Mind",
                    "bbox": [0.1, 0.1, 0.9, 0.2],
                },
                {
                    "id": "b_1",
                    "type": "paragraph",
                    "page": 1,
                    "text": "Sample parsed body text.",
                    "bbox": [0.1, 0.25, 0.9, 0.4],
                },
            ],
            "sections": [],
            "references": [],
        }

    seen_existing: list[str | None] = []

    async def fake_enrich_paper_metadata(**kwargs):
        assert not kwargs["online_metadata"] and not kwargs["llm_metadata"]
        existing = kwargs.get("existing")
        seen_existing.append(existing.arxiv_id if existing is not None else None)
        return EnrichedMetadata(
            title="PICTURE: Enhancing Theory-of-Mind",
            authors=["Eojin Jeon", "SangKeun Lee"],
            venue="ACL 2026",
            venue_short="ACL 2026",
            year=2026,
            arxiv_id=existing.arxiv_id if existing is not None else "",
        )

    monkeypatch.setattr(jq_mod, "parse_pdf_document", fake_parse_pdf_document)
    monkeypatch.setattr(metadata_enricher, "enrich_paper_metadata", fake_enrich_paper_metadata)

    now = utc_now()
    cases = [
        ("p_upload_test", "picture.pdf", ""),
        ("p_arxiv_test", "2501.12345v2.pdf", "2501.12345v2"),
    ]
    for pid, fname, ax_id in cases:
        pdir = services.config.paper_dir(pid)
        pdir.mkdir(parents=True, exist_ok=True)
        (pdir / "source.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
        with services.db.connect() as conn:
            conn.execute(
                """
                INSERT INTO papers(id, title, arxiv_id, parse_status, parse_progress, pdf_filename, created_at, updated_at)
                VALUES (?, ?, ?, 'queued', 0, ?, ?, ?)
                """,
                (pid, fname, ax_id, fname, now, now),
            )
        assert not asyncio.run(services.job_queue._process_paper(pid, threading.Event()))
        with services.db.connect() as conn:
            row = conn.execute(
                "SELECT parse_status, parse_error, title, first_author, venue_short, year, arxiv_id FROM papers WHERE id = ?",
                (pid,),
            ).fetchone()
        assert row["parse_status"] == "ready", f"Unexpected failure for {pid}: {row['parse_error']}"
        assert row["title"] == "PICTURE: Enhancing Theory-of-Mind"
        assert row["first_author"] == "Eojin Jeon"
        assert row["venue_short"] == "ACL 2026"
        assert row["year"] == 2026
        assert row["arxiv_id"] == ax_id
        assert (pdir / "blocks.json").is_file()

    assert seen_existing == ["", "2501.12345v2"]




def test_mac_library_is_outside_bundle_and_native_picker_can_cancel(tmp_path, monkeypatch):
    import sys
    from lede.win_shell import pick_directory

    monkeypatch.setattr(app_config, "is_frozen", lambda: True)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("LEDE_DATA_DIR", raising=False)
    state = tmp_path / "Library" / "Application Support" / "Lede"
    assert app_config.get_state_dir() == state.resolve()
    assert app_config.resolve_data_dir() == ((state / "data").resolve(), "default")
    assert app_config.can_change_data_dir() and not app_config.is_portable()
    results = iter([(str(tmp_path / "我的论文"),), None])

    def choose(mode, **kwargs):
        assert mode == 42 and kwargs == {"directory": str(tmp_path), "allow_multiple": False}
        return next(results)

    view = SimpleNamespace(windows=[SimpleNamespace(create_file_dialog=choose)], FileDialog=SimpleNamespace(FOLDER=42))
    monkeypatch.setitem(sys.modules, "webview", view)
    assert pick_directory("选择", tmp_path) == str(tmp_path / "我的论文")
    assert pick_directory("选择", tmp_path) is None


def test_mac_desktop_starts_cocoa_without_windows_tray(tmp_path, monkeypatch):
    import sys

    entry = runpy.run_path(str(Path(__file__).resolve().parents[2] / "packaging/windows/launcher.py"))
    monkeypatch.setattr(sys, "platform", "darwin")
    started = {}
    created = {}

    def create(title, url, **kwargs):
        created.update(title=title, url=url, **kwargs)
        return SimpleNamespace()  # registering Windows-only close handlers would fail

    view = SimpleNamespace(settings={}, create_window=create, start=lambda **kwargs: started.update(kwargs))
    monkeypatch.setitem(sys.modules, "webview", view)
    assert not entry["_run_desktop_window"]("http://127.0.0.1:8421", 8421, tmp_path, tmp_path, Path())
    assert created["title"] == "Lede" and "?v=" in created["url"]
    assert started["gui"] == "cocoa" and not started["private_mode"]
    assert view.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"]


def test_desktop_release_assembles_only_the_complete_version(tmp_path):
    import pytest

    module = runpy.run_path(str(Path(__file__).resolve().parents[2] / "packaging/release.py"))
    version = module["version_for_build"]()
    assert version == module["version_for_build"]("v" + version)
    with pytest.raises(ValueError):
        module["version_for_build"]("v999.0.0")
    files = [
        f"Lede-Setup-{version}-win64.exe", f"Lede-Portable-{version}-win64.zip",
        f"Lede-Setup-{version}-macos-arm64.dmg", f"Lede-Setup-{version}-macos-x86_64.dmg",
    ]
    checksum = tmp_path / "SHA256SUMS.txt"
    for name in files:
        with pytest.raises(ValueError):
            module["assemble"](tmp_path, version)
        assert not checksum.exists()
        (tmp_path / name).write_bytes(name.encode())
    module["assemble"](tmp_path, version)
    assert checksum.read_text().splitlines() == [
        f"{hashlib.sha256(name.encode()).hexdigest()}  {name}" for name in files
    ]
    assert "macOS" in (tmp_path / "notes.md").read_text(encoding="utf-8")
