from __future__ import annotations

import asyncio
import json
import os
import platform
import re
import sys
import time
from pathlib import Path
from urllib.parse import quote

import httpx

from .. import __version__, config as app_config

DEFAULT_GITHUB_REPO = "xumuxi142857/Lede"
COS_BASE = "https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com"
COS_MANIFEST = f"{COS_BASE}/latest.json"
CACHE_TTL_SECONDS = 2 * 3600
_REPO_PATTERN = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*/(?!\.{1,2}$)[A-Za-z0-9_.-]+")
_STABLE_TAG = re.compile(r"[vV]?[0-9]+(?:\.[0-9]+){1,3}(?:\+[A-Za-z0-9.-]+)?")
_MIRROR_TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+")
_SHA256 = re.compile(r"[0-9a-f]{64}")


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


def _matches_platform(name: str, platform_name: str, portable: bool) -> bool:
    if not name or "/" in name or "\\" in name:
        return False
    lower = name.lower()
    if platform_name == "win32":
        if portable:
            return "portable" in lower and lower.endswith(".zip")
        return "setup" in lower and lower.endswith(".exe")
    return platform_name == "darwin" and lower.endswith(".dmg")


def _official_package(tag: str, platform_name: str, portable: bool) -> str:
    version = tag.lstrip("vV")
    if platform_name == "darwin":
        arch = platform.machine().lower()
        if arch not in ("arm64", "x86_64"):
            raise ValueError("Unsupported macOS architecture")
        return f"Lede-Setup-{version}-macos-{arch}.dmg"
    return f"Lede-Portable-{version}-win64.zip" if portable else f"Lede-Setup-{version}-win64.exe"


def _valid_size(value: object) -> bool:
    # Match Number.isSafeInteger in the publisher and the download UI.
    return type(value) is int and 0 < value < 2**53


def _pick_download_asset(
    assets: list[dict],
    *,
    platform_name: str,
    portable: bool,
    fallback_url: str,
) -> tuple[str, str]:
    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = str(asset.get("name") or "")
        url = str(asset.get("browser_download_url") or "")
        if url.startswith("https://") and _matches_platform(name, platform_name, portable):
            return url, name
    return fallback_url, ""


def _cache_path() -> Path:
    return app_config.get_state_dir() / "update_cache.json"


def _read_cache(repo: str, platform_name: str, portable: bool, current: str) -> dict | None:
    path = _cache_path()
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        return None
    if (
        not isinstance(data, dict)
        or data.get("repo") != repo
        or data.get("platform") != platform_name
        or data.get("portable") is not portable
        or data.get("checked_for") != current
        or data.get("source") not in ("cos", "github")
    ):
        return None
    checked_at = data.get("checked_at")
    now = time.time()
    if not isinstance(checked_at, (float, int)) or not now - CACHE_TTL_SECONDS < checked_at <= now:
        return None
    tag = data.get("tag")
    if not isinstance(tag, str) or len(tag) > 80 or not _STABLE_TAG.fullmatch(tag):
        return None
    name = data.get("asset_name")
    if not isinstance(name, str):
        return None
    if name or platform_name in ("win32", "darwin"):
        if not _matches_platform(name, platform_name, portable):
            return None
        if not _valid_size(data.get("asset_size")):
            return None
    if (platform_name in ("win32", "darwin") and repo == DEFAULT_GITHUB_REPO
            and name != _official_package(tag, platform_name, portable)):
        return None
    if data["source"] == "cos" and (
        repo != DEFAULT_GITHUB_REPO or platform_name not in ("win32", "darwin") or not _MIRROR_TAG.fullmatch(tag)
        or not _SHA256.fullmatch(str(data.get("asset_sha256") or ""))
    ):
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
    return raw if _REPO_PATTERN.fullmatch(raw) else DEFAULT_GITHUB_REPO


def _release_info(release: dict, *, repo: str, current: str, cached: bool) -> dict:
    # Reconstruct every destination, including on cache hits. The service never
    # passes through an arbitrary URL from either feed or the local cache.
    tag = release["tag"]
    latest = tag.lstrip("vV")
    releases = f"https://github.com/{repo}/releases"
    release_url = f"{releases}/tag/{quote(tag)}"
    name = release["asset_name"]
    github_url = f"{releases}/download/{quote(tag)}/{quote(name)}" if name else ""
    url = f"{COS_BASE}/{name}" if release["source"] == "cos" else github_url
    sha256 = str(release.get("asset_sha256") or "")
    return {
        "ok": True,
        "cached": cached,
        "current_version": current,
        "latest_version": latest,
        "has_update": is_newer_version(latest, current),
        "package_pending": not name and release["platform"] in ("win32", "darwin"),
        "release_url": release_url,
        "download_url": url or release_url,
        "download_source": release["source"],
        "github_repo": repo,
        "github_download_url": github_url,
        "asset_name": name,
        "asset_size": release["asset_size"] if name else 0,
        "asset_sha256": sha256 if _SHA256.fullmatch(sha256) else "",
        "published_at": str(release.get("published_at") or ""),
        "notes": str(release.get("notes") or "")[:1200],
        "error": "",
    }


async def _fetch_release(
    source: str, *, repo: str, current: str, platform_name: str, portable: bool,
) -> dict:
    mirror = source == "cos"
    url = COS_MANIFEST if mirror else f"https://api.github.com/repos/{repo}/releases/latest"
    headers = {
        "Accept": "application/json" if mirror else "application/vnd.github+json",
        "User-Agent": f"Lede/{current}",
        "Cache-Control": "no-store",
    }
    # Bound the entire request, even for a server sending a slow trickle of data.
    timeout = 2.0 if mirror else 4.0
    async with asyncio.timeout(timeout):
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            resp = await client.get(url, headers=headers)
        resp.raise_for_status()
        body = resp.json()

    if not isinstance(body, dict) or body.get("draft") or body.get("prerelease"):
        raise ValueError("No published stable release")
    tag = body.get("tag_name")
    if not isinstance(tag, str) or len(tag) > 80 or not _STABLE_TAG.fullmatch(tag):
        raise ValueError("Invalid release version")
    releases = f"https://github.com/{repo}/releases"
    if mirror and (
        not _MIRROR_TAG.fullmatch(tag)
        or body.get("html_url") != f"{releases}/tag/{tag}"
        or body.get("draft") is not False or body.get("prerelease") is not False
    ):
        raise ValueError("Invalid mirror metadata")

    prefix = COS_BASE if mirror else f"{releases}/download/{quote(tag)}"
    raw_assets = body.get("assets", [])
    if not isinstance(raw_assets, list):
        raise ValueError("Invalid release assets")
    expected = None
    if repo == DEFAULT_GITHUB_REPO and platform_name in ("win32", "darwin"):
        expected = _official_package(tag, platform_name, portable)
    assets = []
    for asset in raw_assets:
        if not isinstance(asset, dict) or asset.get("state") != "uploaded":
            continue
        name = asset.get("name")
        if not isinstance(name, str) or (expected and name != expected):
            continue
        if not _valid_size(asset.get("size")):
            continue
        if asset.get("browser_download_url") == f"{prefix}/{quote(name)}":
            assets.append(asset)
    _, name = _pick_download_asset(assets, platform_name=platform_name, portable=portable, fallback_url="")
    selected = next((a for a in assets if a["name"] == name), {})
    digest = re.fullmatch(r"sha256:([0-9A-Fa-f]{64})", str(selected.get("digest") or ""))
    if mirror and (len(assets) != 1 or not name or not digest):
        raise ValueError("Missing or invalid mirror package")

    return {
        "source": source,
        "repo": repo,
        "platform": platform_name,
        "portable": portable,
        "checked_for": current,
        "checked_at": time.time(),
        "tag": tag,
        "asset_name": name,
        "asset_size": selected.get("size", 0),
        "asset_sha256": digest.group(1).lower() if digest else "",
        "published_at": str(body.get("published_at") or ""),
        "notes": str(body.get("body") or "").strip()[:1200],
    }


def _prefer_github(mirror: dict, github: dict) -> bool:
    if is_newer_version(github["tag"], mirror["tag"]):
        return True
    # Both feeds describe the same package. If the binary was replaced on
    # GitHub, don't offer an out-of-date mirror under the same version number.
    return github["asset_name"] == mirror["asset_name"] and (
        github["asset_size"] != mirror["asset_size"]
        or bool(github["asset_sha256"] and github["asset_sha256"] != mirror["asset_sha256"])
    )


async def check_for_updates(
    *,
    force: bool = False,
    current_version: str = __version__,
    platform_name: str = sys.platform,
    portable: bool | None = None,
) -> dict:
    repo = get_update_repo()
    is_port = app_config.is_portable() if portable is None else portable
    if not force:
        cached = _read_cache(repo, platform_name, is_port, current_version)
        if cached is not None:
            return _release_info(cached, repo=repo, current=current_version, cached=True)

    # Never mix releases from a configured fork with the official mirror.
    sources = ("cos", "github") if repo == DEFAULT_GITHUB_REPO and platform_name in ("win32", "darwin") else ("github",)
    release = None
    error = ""
    for source in sources:
        try:
            candidate = await _fetch_release(
                source, repo=repo, current=current_version, platform_name=platform_name, portable=is_port,
            )
        except (httpx.HTTPError, TimeoutError, OSError, ValueError, RecursionError) as exc:
            error = str(exc) or "Update request timed out"
            continue

        if source == "cos" and is_newer_version(current_version, candidate["tag"]):
            continue
        if release is None or _prefer_github(release, candidate):
            release = candidate
        # A mirror that hasn't advanced might be lagging behind the GitHub
        # release. Always consult GitHub on a manual refresh as well.
        if not force and is_newer_version(release["tag"], current_version):
            break

    if release is None:
        releases_page = f"https://github.com/{repo}/releases"
        return {
            "ok": False,
            "cached": False,
            "current_version": current_version,
            "latest_version": "",
            "has_update": False,
            "release_url": releases_page,
            "download_url": releases_page,
            "download_source": "github",
            "github_repo": repo,
            "github_download_url": "",
            "asset_name": "",
            "asset_size": 0,
            "asset_sha256": "",
            "published_at": "",
            "notes": "",
            "error": error,
        }

    # A tag can become visible before all platform packages have finished uploading.
    if release["asset_name"] or platform_name not in ("win32", "darwin"):
        _write_cache(release)
    return _release_info(release, repo=repo, current=current_version, cached=False)
