from __future__ import annotations

import asyncio
import hashlib
import os
import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

import httpx


@dataclass(frozen=True)
class ModelSpec:
    name: str = "PP-DocLayoutV3-FP16"
    repository: str = "bu44er/PP-DocLayoutV3-FP16-ONNX"
    revision: str = "58dfa00ba1135e027817cbd5802f1f0df62aa5c0"
    filename: str = "PP-DocLayoutV3-fp16.onnx"
    expected_bytes: int = 67_372_587
    sha256: str = "8bb693ed3b5dcc1cf926b15d89dfe6abf62bc11cdd0afd33c8ffe039db6f8209"
    output_name: str = "det"

    @property
    def local_filename(self) -> str:
        return f"{self.name}-{self.revision}.onnx"

    def download_urls(self) -> list[str]:
        path = f"{self.repository}/resolve/{self.revision}/{self.filename}"
        return [
            f"https://huggingface.co/{path}",
            f"https://hf-mirror.com/{path}",
        ]


DEFAULT_MODEL_SPEC = ModelSpec()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_model_file(path: Path, spec: ModelSpec = DEFAULT_MODEL_SPEC) -> None:
    if not path.is_file():
        raise FileNotFoundError(f"Layout model not found at {path}")
    size = path.stat().st_size
    if size != spec.expected_bytes:
        raise ValueError(
            f"Layout model size mismatch: expected {spec.expected_bytes} bytes, got {size}"
        )
    digest = sha256_file(path)
    if digest != spec.sha256:
        raise ValueError(
            f"Layout model SHA-256 mismatch: expected {spec.sha256[:12]}..., got {digest[:12]}..."
        )


class ModelManager:
    def __init__(
        self,
        models_dir: Path,
        env_model_path: str = "",
        get_custom_path: Callable[[], str] | None = None,
        bundled_models_dir: Path | None = None,
        spec: ModelSpec = DEFAULT_MODEL_SPEC,
        urls: list[str] | None = None,
    ) -> None:
        self.models_dir = models_dir
        self.env_model_path = env_model_path
        self._get_custom_path = get_custom_path or (lambda: "")
        self.bundled_models_dir = bundled_models_dir
        self.spec = spec
        self._urls = urls
        self._lock = threading.Lock()
        self._async_lock: asyncio.Lock | None = None
        self._state = "missing"
        self._downloaded_bytes = 0
        self._active_source = ""
        self._error = ""
        self._verified_path: Path | None = None

    def _candidate_paths(self) -> list[Path]:
        paths: list[Path] = []
        for raw in (self._get_custom_path(), self.env_model_path):
            cleaned = (raw or "").strip()
            if cleaned:
                paths.append(Path(cleaned).expanduser())
        paths.append(self.models_dir / self.spec.local_filename)
        if self.bundled_models_dir is not None:
            bundled = self.bundled_models_dir / self.spec.local_filename
            if bundled not in paths:
                paths.append(bundled)
        return paths

    def find_ready_model(self, *, verify_hash: bool = False) -> Path | None:
        for candidate in self._candidate_paths():
            if not candidate.is_file():
                continue
            if candidate.stat().st_size != self.spec.expected_bytes:
                continue
            if not verify_hash and self._verified_path == candidate:
                return candidate
            try:
                verify_model_file(candidate, self.spec)
            except ValueError:
                continue
            with self._lock:
                self._verified_path = candidate
                self._state = "ready"
                self._downloaded_bytes = self.spec.expected_bytes
                self._error = ""
            return candidate
        return None

    def get_status(self) -> dict:
        with self._lock:
            state = self._state
            downloaded = self._downloaded_bytes
            error = self._error
            source = self._active_source
            verified = self._verified_path

        if state != "downloading":
            if verified and verified.is_file() and verified.stat().st_size == self.spec.expected_bytes:
                return self._format_status("ready", self.spec.expected_bytes, str(verified), source, "")
            # Lightweight presence & size check for polling (full SHA-256 runs before loading/after download)
            for candidate in self._candidate_paths():
                if candidate.is_file():
                    if candidate.stat().st_size == self.spec.expected_bytes:
                        return self._format_status("ready", self.spec.expected_bytes, str(candidate), source, "")
                    return self._format_status(
                        "error",
                        candidate.stat().st_size,
                        str(candidate),
                        source,
                        "Existing model file has unexpected size; re-download or verify path.",
                    )
            if state == "error":
                return self._format_status("error", downloaded, str(self.models_dir / self.spec.local_filename), source, error)
            return self._format_status("missing", 0, str(self.models_dir / self.spec.local_filename), "", "")

        return self._format_status("downloading", downloaded, str(self.models_dir / self.spec.local_filename), source, "")

    def _format_status(
        self, state: str, downloaded: int, path: str, source: str, error: str
    ) -> dict:
        total = self.spec.expected_bytes
        progress = int(min(100, round(downloaded * 100 / total))) if total > 0 else 0
        return {
            "name": self.spec.name,
            "state": state,
            "downloaded_bytes": downloaded,
            "total_bytes": total,
            "progress": progress,
            "path": path,
            "source": source,
            "sha256": self.spec.sha256,
            "error": error,
        }

    async def ensure_model(self) -> Path:
        ready = self.find_ready_model(verify_hash=True)
        if ready is not None:
            return ready
        if self._async_lock is None:
            self._async_lock = asyncio.Lock()
        async with self._async_lock:
            ready = self.find_ready_model(verify_hash=True)
            if ready is not None:
                return ready
            return await self._download()

    async def _download(self) -> Path:
        self.models_dir.mkdir(parents=True, exist_ok=True)
        target = self.models_dir / self.spec.local_filename
        urls = self._urls if self._urls is not None else self.spec.download_urls()
        errors: list[str] = []

        with self._lock:
            self._state = "downloading"
            self._downloaded_bytes = 0
            self._error = ""

        timeout = httpx.Timeout(connect=20.0, read=60.0, write=30.0, pool=20.0)
        async with httpx.AsyncClient(follow_redirects=True, timeout=timeout) as client:
            for url in urls:
                host = httpx.URL(url).host or url
                part = self.models_dir / f"{self.spec.local_filename}.{uuid.uuid4().hex}.part"
                with self._lock:
                    self._active_source = host
                    self._downloaded_bytes = 0
                try:
                    hasher = hashlib.sha256()
                    received = 0
                    async with client.stream("GET", url) as resp:
                        if resp.status_code != 200:
                            errors.append(f"{host}: HTTP {resp.status_code}")
                            continue
                        with part.open("wb") as fh:
                            async for chunk in resp.aiter_bytes(chunk_size=262_144):
                                if not chunk:
                                    continue
                                received += len(chunk)
                                if received > self.spec.expected_bytes:
                                    raise ValueError(
                                        f"Download exceeded expected size ({self.spec.expected_bytes} bytes)"
                                    )
                                fh.write(chunk)
                                hasher.update(chunk)
                                with self._lock:
                                    self._downloaded_bytes = received

                    if received != self.spec.expected_bytes:
                        raise ValueError(
                            f"Incomplete download: {received}/{self.spec.expected_bytes} bytes"
                        )
                    digest = hasher.hexdigest()
                    if digest != self.spec.sha256:
                        raise ValueError(
                            f"SHA-256 verification failed ({digest[:12]} != {self.spec.sha256[:12]})"
                        )
                    os.replace(part, target)
                    with self._lock:
                        self._verified_path = target
                        self._state = "ready"
                        self._downloaded_bytes = self.spec.expected_bytes
                        self._error = ""
                    return target
                except Exception as exc:
                    errors.append(f"{host}: {exc}")
                    if part.exists():
                        try:
                            part.unlink()
                        except OSError:
                            pass

        summary = "Failed to download layout model. " + "; ".join(errors)
        with self._lock:
            self._state = "error"
            self._error = summary
        raise RuntimeError(summary)
