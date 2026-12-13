from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import quote

import httpx

from .. import __version__, config as app_config

DEFAULT_GITHUB_REPO = "xumuxi142857/Lede"
CACHE_TTL_SECONDS = 2 * 3600
_REPO_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_STABLE_TAG = re.compile(r"[vV]?\d+(?:\.\d+){1,3}(?:\+[A-Za-z0-9.-]+)?")


def parse_version(raw: str) -> tuple[tuple[int, ...], bool]:
    cleaned = (raw or "").strip().lstrip("vV")
    base, sep, suffix = cleaned.partition("-")
    base = base.partition("+")[0]
    parts: list[int] = []
    for token in base.split("."):
        m = re.match(r"^(\d+)", token.strip())
        if not m:
            break
        parts.append(int(m.group(1)))
    if not parts:
        return (0,), True
    is_prerelease = bool(sep and suffix.strip())
    return tuple(parts), is_prerelease


def is_newer_version(latest: str, current: str) -> bool:
    latest_core, latest_pre = parse_version(latest)
    current_core, current_pre = parse_version(current)
    width = max(len(latest_core), len(current_core))
    l_pad = latest_core + (0,) * (width - len(latest_core))
    c_pad = current_core + (0,) * (width - len(current_core))
    if l_pad != c_pad:
        return l_pad > c_pad
    return (not latest_pre) and current_pre


def _safe_https_url(raw: str) -> str:
    value = (raw or "").strip()
    return value if value.startswith("https://") else ""


def _pick_download_asset(
    assets: list[dict],
    *,
    platform_name: str,
    portable: bool,
    fallback_url: str,
) -> tuple[str, str]:
    normalized = [
        (str(a.get("name") or ""), _safe_https_url(str(a.get("browser_download_url") or "")))
        for a in assets
        if isinstance(a, dict)
    ]
    if platform_name == "win32":
        want = (
            lambda n: "portable" in n and n.endswith(".zip")
            if portable
            else "setup" in n and n.endswith(".exe")
        )
        for name, url in normalized:
            if url and want(name.lower()):
                return url, name
    elif platform_name == "darwin":
        for name, url in normalized:
            if url and name.lower().endswith(".dmg"):
                return url, name
    return fallback_url, ""


def _cache_path() -> Path:
    return app_config.get_state_dir() / "update_cache.json"


def _read_cache(repo: str, platform_name: str, portable: bool) -> dict | None:
    path = _cache_path()
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if (
        not isinstance(data, dict)
        or data.get("repo") != repo
        or data.get("platform") != platform_name
        or data.get("portable") is not portable
    ):
        return None
    checked_at = data.get("checked_at")
    if not isinstance(checked_at, (float, int)) or not 0 <= time.time() - checked_at < CACHE_TTL_SECONDS:
        return None
    if not _STABLE_TAG.fullmatch(str(data.get("tag") or "")):
        return None
    return data


def _write_cache(payload: dict) -> None:
    path = _cache_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass


def get_update_repo() -> str:
    raw = os.getenv("LEDE_UPDATE_REPO", DEFAULT_GITHUB_REPO).strip()
    return raw if _REPO_PATTERN.match(raw) else DEFAULT_GITHUB_REPO


def _release_info(release: dict, *, repo: str, current: str, cached: bool) -> dict:
    # Rebuild links even on cache hits. Neither the cache nor the release text
    # may redirect a download button to a different site or another repository.
    tag = str(release["tag"])
    latest = tag.lstrip("vV")
    releases = f"https://github.com/{repo}/releases"
    release_url = f"{releases}/tag/{quote(tag)}"
    name = str(release.get("asset_name") or "")
    size = release.get("asset_size")
    valid_asset = (
        isinstance(size, int) and size > 0
        and "/" not in name and "\\" not in name
        and name.lower().endswith((".exe", ".zip", ".dmg"))
    )
    download_url = f"{releases}/download/{quote(tag)}/{quote(name)}" if valid_asset else release_url
    return {
        "ok": True,
        "cached": cached,
        "current_version": current,
        "latest_version": latest,
        "has_update": is_newer_version(latest, current),
        "package_pending": not valid_asset and release["platform"] == "win32",
        "release_url": release_url,
        "download_url": download_url,
        "asset_name": name if valid_asset else "",
        "asset_size": size if valid_asset else 0,
        "published_at": str(release.get("published_at") or ""),
        "notes": str(release.get("notes") or "")[:1200],
        "error": "",
    }


async def check_for_updates(
    *,
    force: bool = False,
    current_version: str = __version__,
    platform_name: str = sys.platform,
    portable: bool | None = None,
) -> dict:
    repo = get_update_repo()
    is_port = app_config.is_portable() if portable is None else portable
    releases_page = f"https://github.com/{repo}/releases"

    if not force:
        cached = _read_cache(repo, platform_name, is_port)
        if cached is not None:
            return _release_info(cached, repo=repo, current=current_version, cached=True)

    api_url = f"https://api.github.com/repos/{repo}/releases/latest"
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": f"Lede/{current_version}",
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(8.0), follow_redirects=True) as client:
            resp = await client.get(api_url, headers=headers)
        resp.raise_for_status()
        body = resp.json()
        if not isinstance(body, dict) or body.get("draft") or body.get("prerelease"):
            raise ValueError("No published stable release")
        tag = str(body.get("tag_name") or "").strip()
        if not _STABLE_TAG.fullmatch(tag):
            raise ValueError("Invalid release version")
        assets = [
            asset for asset in body.get("assets", [])
            if isinstance(asset, dict) and asset.get("state") == "uploaded"
            and isinstance(asset.get("size"), int) and asset["size"] > 0
            and asset.get("browser_download_url")
            == f"{releases_page}/download/{quote(tag)}/{quote(str(asset.get('name') or ''))}"
        ]
    except Exception as exc:
        return {
            "ok": False,
            "cached": False,
            "current_version": current_version,
            "latest_version": "",
            "has_update": False,
            "release_url": releases_page,
            "download_url": releases_page,
            "asset_name": "",
            "published_at": "",
            "notes": "",
            "error": str(exc),
        }

    _, asset_name = _pick_download_asset(
        assets,
        platform_name=platform_name,
        portable=is_port,
        fallback_url=releases_page,
    )
    release = {
        "repo": repo,
        "platform": platform_name,
        "portable": is_port,
        "checked_at": time.time(),
        "tag": tag,
        "asset_name": asset_name,
        "asset_size": next((a["size"] for a in assets if a.get("name") == asset_name), 0),
        "published_at": str(body.get("published_at") or ""),
        "notes": str(body.get("body") or "").strip()[:1200],
    }
    # A tag can become visible before both Windows packages have finished uploading.
    if asset_name or platform_name != "win32":
        _write_cache(release)
    return _release_info(release, repo=repo, current=current_version, cached=False)
