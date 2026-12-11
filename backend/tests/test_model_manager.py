from __future__ import annotations

import asyncio
import hashlib
from pathlib import Path

import httpx
import pytest

from lede.services.model_manager import ModelManager, ModelSpec


def test_model_manager_mirror_fallback_and_sha256_verification(tmp_path: Path, monkeypatch):
    payload = b"lede-fake-onnx-weights-payload" * 16
    digest = hashlib.sha256(payload).hexdigest()
    spec = ModelSpec(
        name="TestLayout",
        revision="rev1",
        filename="test.onnx",
        expected_bytes=len(payload),
        sha256=digest,
    )

    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        if "primary.invalid" in str(request.url):
            return httpx.Response(503)
        if "corrupt.invalid" in str(request.url):
            return httpx.Response(200, content=b"x" * len(payload))
        return httpx.Response(200, content=payload)

    transport = httpx.MockTransport(handler)
    real_async_client = httpx.AsyncClient

    def patched_client(*args, **kwargs):
        kwargs["transport"] = transport
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", patched_client)

    mgr = ModelManager(
        models_dir=tmp_path / "models",
        spec=spec,
        urls=[
            "https://primary.invalid/test.onnx",
            "https://corrupt.invalid/test.onnx",
            "https://mirror.invalid/test.onnx",
        ],
    )
    assert mgr.get_status()["state"] == "missing"
    resolved = asyncio.run(mgr.ensure_model())
    assert resolved.is_file()
    assert resolved.read_bytes() == payload
    assert len(calls) == 3
    assert mgr.get_status()["state"] == "ready"
    assert not list((tmp_path / "models").glob("*.part"))


def test_model_manager_rejects_bad_hash_without_saving(tmp_path: Path, monkeypatch):
    payload = b"expected-bytes"
    spec = ModelSpec(
        name="TestLayout",
        revision="rev1",
        filename="test.onnx",
        expected_bytes=len(payload),
        sha256=hashlib.sha256(payload).hexdigest(),
    )
    transport = httpx.MockTransport(lambda _r: httpx.Response(200, content=b"tampered-bytes"))
    real_async_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda *a, **kw: real_async_client(*a, transport=transport, **kw))

    mgr = ModelManager(models_dir=tmp_path / "models", spec=spec, urls=["https://mirror.invalid/test.onnx"])
    with pytest.raises(RuntimeError):
        asyncio.run(mgr.ensure_model())
    assert mgr.get_status()["state"] == "error"
    assert not (tmp_path / "models" / spec.local_filename).exists()
