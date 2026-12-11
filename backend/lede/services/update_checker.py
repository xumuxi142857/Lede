from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path

import httpx

from .. import __version__, config as app_config

DEFAULT_GITHUB_REPO = "xumuxi142857/Lede"
CACHE_TTL_SECONDS = 12 * 3600
_REPO_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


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


def _read_cache(repo: str, current: str) -> dict | None:
    path = _cache_path()
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    checked_at = float(data.get("checked_at") or 0)
    if data.get("repo") != repo or (time.time() - checked_at) > CACHE_TTL_SECONDS:
        return None
    latest = str(data.get("latest_version") or "").strip()
    if not latest:
        return None
    return {
        "ok": True,
        "cached": True,
        "current_version": current,
        "latest_version": latest,
        "has_update": is_newer_version(latest, current),
        "release_url": _safe_https_url(str(data.get("release_url") or "")),
        "download_url": _safe_https_url(str(data.get("download_url") or "")),
        "asset_name": str(data.get("asset_name") or ""),
        "published_at": str(data.get("published_at") or ""),
        "notes": str(data.get("notes") or ""),
        "error": "",
    }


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
        cached = _read_cache(repo, current_version)
        if cached is not None:
            return cached

    api_url = f"https://api.github.com/repos/{repo}/releases/latest"
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": f"Lede/{current_version}",
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(8.0), follow_redirects=True) as client:
            resp = await client.get(api_url, headers=headers)
        if resp.status_code == 404:
            return {
                "ok": True,
                "cached": False,
                "current_version": current_version,
                "latest_version": current_version,
                "has_update": False,
                "release_url": releases_page,
                "download_url": releases_page,
                "asset_name": "",
                "published_at": "",
                "notes": "",
                "error": "",
            }
        resp.raise_for_status()
        body = resp.json()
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

    tag = str(body.get("tag_name") or "").strip()
    latest = tag.lstrip("vV") or current_version
    release_url = _safe_https_url(str(body.get("html_url") or "")) or releases_page
    download_url, asset_name = _pick_download_asset(
        body.get("assets") or [],
        platform_name=platform_name,
        portable=is_port,
        fallback_url=release_url,
    )
    notes = str(body.get("body") or "").strip()[:1200]
    published_at = str(body.get("published_at") or "")

    _write_cache(
        {
            "repo": repo,
            "checked_at": time.time(),
            "latest_version": latest,
            "release_url": release_url,
            "download_url": download_url,
            "asset_name": asset_name,
            "published_at": published_at,
            "notes": notes,
        }
    )

    return {
        "ok": True,
        "cached": False,
        "current_version": current_version,
        "latest_version": latest,
        "has_update": is_newer_version(latest, current_version),
        "release_url": release_url,
        "download_url": download_url,
        "asset_name": asset_name,
        "published_at": published_at,
        "notes": notes,
        "error": "",
    }
