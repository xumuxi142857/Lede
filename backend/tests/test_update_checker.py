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
    assert initial["github_repo"] == "owner/reader" and initial["download_source"] == "github"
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


MIRROR = "https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com"
COS = f"{MIRROR}/latest.json"
GITHUB = "https://api.github.com/repos/xumuxi142857/Lede/releases/latest"
OFFICIAL = "https://github.com/xumuxi142857/Lede/releases"


def official(version, *, mirror=False):
    prefix = MIRROR if mirror else f"{OFFICIAL}/download/v{version}"
    return {
        "tag_name": f"v{version}",
        "html_url": f"{OFFICIAL}/tag/v{version}",
        "draft": False,
        "prerelease": False,
        "published_at": "2026-12-14T02:00:00Z",
        "body": "镜像更新" if mirror else "GitHub update",
        "assets": [
            {
                "name": name, "state": "uploaded", "size": size, "digest": f"sha256:{digest * 64}",
                "browser_download_url": f"{prefix}/{name}",
            }
            for name, size, digest in (
                (f"Lede-Setup-{version}-win64.exe", 110000000, "a"),
                (f"Lede-Portable-{version}-win64.zip", 128000000, "b"),
            )
        ],
    }


@pytest.fixture
def feeds(tmp_path, monkeypatch):
    replies = {COS: official("0.6.1", mirror=True), GITHUB: official("0.6.1")}
    calls = []

    def serve(request):
        url = str(request.url)
        calls.append(url)
        assert request.headers["Cache-Control"] == "no-store"
        assert request.extensions["timeout"]["read"] <= (2 if url == COS else 4)
        result = replies[url]
        if isinstance(result, Exception):
            raise result
        if isinstance(result, httpx.Response):
            return result
        return httpx.Response(200, json=result)

    original = httpx.AsyncClient
    monkeypatch.delenv("LEDE_UPDATE_REPO", raising=False)
    monkeypatch.setattr(updates.app_config, "get_state_dir", lambda: tmp_path)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(serve), **kw))
    return replies, calls


@pytest.mark.parametrize("portable", [False, True])
def test_official_mirror_prefers_local_package_with_same_tag_github_fallback(feeds, portable):
    replies, calls = feeds
    result = check(current="0.6.0", portable=portable)
    selected = int(portable)
    assert result["ok"] and result["has_update"] and result["download_source"] == "cos"
    assert result["github_repo"] == "xumuxi142857/Lede"
    assert result["release_url"] == replies[COS]["html_url"]
    assert result["download_url"] == replies[COS]["assets"][selected]["browser_download_url"]
    assert result["github_download_url"] == replies[GITHUB]["assets"][selected]["browser_download_url"]
    assert result["asset_size"] == replies[COS]["assets"][selected]["size"]
    assert result["asset_sha256"] == ("b" if portable else "a") * 64
    assert check(current="0.6.0", portable=portable) == {**result, "cached": True}
    assert calls == [COS]


@pytest.mark.parametrize("version", ["0.5.1", "0.6.0"])
def test_stale_or_current_manifest_checks_github(feeds, version):
    replies, calls = feeds
    replies[COS] = official(version, mirror=True)
    result = check(current="0.6.0")
    assert calls == [COS, GITHUB]
    assert result["download_source"] == "github" and result["latest_version"] == "0.6.1"
    assert result["download_url"] == result["github_download_url"] == replies[GITHUB]["assets"][0]["browser_download_url"]


def test_manual_check_prefers_newer_or_corrected_github_package(feeds):
    replies, calls = feeds
    assert check()["download_source"] == "cos"
    assert check(force=True)["download_source"] == "cos"
    assert calls == [COS, COS, GITHUB]
    replies[GITHUB]["assets"][0]["digest"] = "sha256:" + "c" * 64
    revised = check(force=True)
    assert revised["download_source"] == "github" and revised["asset_sha256"] == "c" * 64
    replies[GITHUB] = official("0.6.2")
    assert check(force=True)["latest_version"] == "0.6.2"
    assert check()["download_source"] == "github"


@pytest.mark.parametrize("error", [
    httpx.ReadTimeout("timeout"),
    httpx.Response(302, headers={"Location": "https://example.test/redirect"}),
    httpx.Response(403),
    httpx.Response(200, text="not JSON"),
    {"tag_name": "v0.6.1", "assets": []},
])
def test_offline_invalid_and_redirecting_mirrors_fall_back(feeds, error):
    replies, calls = feeds
    replies[COS] = error
    assert check()["download_source"] == "github"
    assert calls == [COS, GITHUB]


def test_mirror_rejects_untrusted_or_incomplete_metadata(feeds):
    replies, _ = feeds
    for field, value in (
        ("html_url", "https://example.test/releases"), ("prerelease", True), ("draft", True),
        ("tag_name", "v0.6.2"), ("assets", None),
    ):
        replies[COS] = {**official("0.6.1", mirror=True), field: value}
        assert check(force=True)["download_source"] == "github"
    for field, value in (
        ("digest", ""), ("digest", "sha256:" + "z" * 64), ("state", "starter"), ("size", True),
        ("size", 2**53),
        ("browser_download_url", f"{MIRROR}.example.test/Lede-Setup-0.6.1-win64.exe"),
        ("browser_download_url", f"{MIRROR}/Lede-Setup-0.6.1-win64.exe?url=x"),
    ):
        replies[COS] = official("0.6.1", mirror=True)
        replies[COS]["assets"][0][field] = value
        assert check(force=True)["download_source"] == "github"


def test_only_matching_official_windows_package_is_offered(feeds):
    replies, _ = feeds
    for source in (COS, GITHUB):
        package = replies[source]["assets"][0]
        old = package["name"]
        package["name"] = "Lede-Setup-0.6.0-win64.exe"
        package["browser_download_url"] = package["browser_download_url"].replace(old, package["name"])
    pending = check()
    assert pending["package_pending"] and not pending["github_download_url"]
    assert pending["download_url"] == pending["release_url"]
    assert not updates._cache_path().exists()
    assert check(portable=True)["download_source"] == "cos"


def test_non_windows_releases_do_not_use_windows_mirror(feeds):
    _, calls = feeds
    info = asyncio.run(updates.check_for_updates(platform_name="linux", current_version="0.6.0"))
    assert calls == [GITHUB]
    assert info["ok"] and info["has_update"] and not info["package_pending"]
    assert not info["asset_name"] and info["download_url"] == info["release_url"]


def test_cache_cannot_change_destination_or_mask_updates_after_an_upgrade(feeds):
    replies, calls = feeds
    check()
    path = updates._cache_path()
    cached = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps(dict(cached, asset_name="Other-Setup.exe")), encoding="utf-8")
    assert not check()["cached"]
    replies[GITHUB] = official("0.6.2")
    assert check(current="0.6.1")["latest_version"] == "0.6.2"
    assert calls == [COS, COS, COS, GITHUB]


def test_github_offline_preserves_good_mirror_and_no_false_success_for_old_mirror(feeds):
    replies, _ = feeds
    replies[GITHUB] = httpx.ConnectError("offline")
    result = check(force=True)
    assert result["ok"] and result["has_update"] and result["download_source"] == "cos"
    failed = check(current="0.6.2")
    assert not failed["ok"] and not failed["github_download_url"]
    assert check()["cached"]


def add_mac_assets(replies):
    for url, prefix in ((COS, MIRROR), (GITHUB, f"{OFFICIAL}/download/v0.7.1")):
        replies[url] = official("0.7.1", mirror=url == COS)
        for arch in ("arm64", "x86_64"):
            name = f"Lede-Setup-0.7.1-macos-{arch}.dmg"
            replies[url]["assets"].append({
                "name": name, "state": "uploaded", "size": 140000000,
                "digest": "sha256:" + "d" * 64, "browser_download_url": f"{prefix}/{name}",
            })


def test_macos_update_cache_respects_architecture_after_migration(feeds, monkeypatch):
    replies, calls = feeds
    add_mac_assets(replies)
    for arch in ("arm64", "x86_64"):
        monkeypatch.setattr(updates.platform, "machine", lambda: arch)
        name = f"Lede-Setup-0.7.1-macos-{arch}.dmg"
        result = asyncio.run(updates.check_for_updates(platform_name="darwin", current_version="0.7.0"))
        assert result["has_update"] and not result["cached"]
        assert result["download_url"] == f"{MIRROR}/{name}"
        assert result["github_download_url"] == f"{OFFICIAL}/download/v0.7.1/{name}"
        assert asyncio.run(updates.check_for_updates(platform_name="darwin", current_version="0.7.0"))["cached"]
    assert calls == [COS, COS]
    assert check(current="0.7.0")["asset_name"] == "Lede-Setup-0.7.1-win64.exe"


def test_macos_waits_for_matching_dmg_and_retries_github(feeds, monkeypatch):
    replies, calls = feeds
    add_mac_assets(replies)
    monkeypatch.setattr(updates.platform, "machine", lambda: "x86_64")
    replies[COS]["assets"].pop()
    intel = replies[GITHUB]["assets"].pop()
    check_mac = lambda: asyncio.run(updates.check_for_updates(platform_name="darwin", current_version="0.7.0"))
    pending = check_mac()
    assert pending["package_pending"] and not pending["asset_name"]
    replies[GITHUB]["assets"].append(intel)
    assert check_mac()["download_url"] == intel["browser_download_url"]
    assert calls == [COS, GITHUB, COS, GITHUB]
