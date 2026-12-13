import asyncio
import json
import time

import httpx
import pytest

from lede.services import update_checker as updates


RELEASES = "https://github.com/owner/reader/releases"


def asset(name, size, state="uploaded"):
    return {"name": name, "browser_download_url": f"{RELEASES}/download/v0.6.0/{name}", "size": size, "state": state}


@pytest.fixture
def release(tmp_path, monkeypatch):
    payload = {
        "tag_name": "v0.6.0",
        "body": "### 阅读\n- 支持调宽。",
        "assets": [
            asset("Lede-Setup-0.6.0-win64.exe", 156000000),
            asset("Lede-Portable-0.6.0-win64.zip", 201000000),
        ],
    }

    async def get(_client, url, headers):
        assert url == "https://api.github.com/repos/owner/reader/releases/latest"
        return httpx.Response(200, json=payload, request=httpx.Request("GET", url, headers=headers))

    monkeypatch.setenv("LEDE_UPDATE_REPO", "owner/reader")
    monkeypatch.setattr(updates.app_config, "get_state_dir", lambda: tmp_path)
    monkeypatch.setattr(httpx.AsyncClient, "get", get)
    return payload


def check(*, current="0.5.1", portable=False, force=False):
    return asyncio.run(updates.check_for_updates(
        platform_name="win32", portable=portable, current_version=current, force=force,
    ))


def test_update_setup_portable_cache_and_refresh(release):
    initial = check()
    assert initial["has_update"] and not initial["cached"]
    assert initial["download_url"] == release["assets"][0]["browser_download_url"]
    assert initial["asset_size"] == 156000000
    assert check()["cached"]
    assert not check(current="0.6.0")["has_update"]
    portable = check(portable=True)
    assert not portable["cached"]
    assert portable["download_url"] == release["assets"][1]["browser_download_url"]
    assert check(portable=True)["asset_size"] == 201000000
    assert not check(portable=True, force=True)["cached"]


def test_stale_or_malformed_cache_is_ignored(release):
    check()
    path = updates._cache_path()
    cache = json.loads(path.read_text(encoding="utf-8"))
    for checked_at in ["invalid", time.time() + 86400, time.time() - updates.CACHE_TTL_SECONDS - 1]:
        path.write_text(json.dumps(dict(cache, checked_at=checked_at)), encoding="utf-8")
        assert not check()["cached"]


def test_incomplete_or_external_download_is_not_advertised(release):
    release["assets"] = [
        asset("Setup.exe", 100, state="starter"),
        asset("SetupEmpty.exe", 0),
        dict(asset("SetupOther.exe", 100), browser_download_url="https://example.test/SetupOther.exe"),
    ]
    release["html_url"] = "https://example.test/fake"
    pending = check()
    assert pending["package_pending"] and not pending["asset_name"]
    assert pending["download_url"] == pending["release_url"] == f"{RELEASES}/tag/v0.6.0"
    release["assets"].append(asset("Setup.exe", 100))
    ready = check()
    assert not ready["package_pending"] and not ready["cached"]
    assert ready["download_url"] == f"{RELEASES}/download/v0.6.0/Setup.exe"


def test_unpublished_or_invalid_releases_are_not_cached(release):
    for key, value in [("draft", True), ("prerelease", True), ("tag_name", "v0.6.0-alpha")]:
        release[key] = value
        result = check()
        assert not result["ok"] and not result["has_update"]
        del release[key]
    assert not updates._cache_path().exists()
