from __future__ import annotations

import json
import logging
import re
import time
from typing import TypeVar

import httpx
from pydantic import BaseModel, Field

from ..settings_store import LLMSettings

logger = logging.getLogger("lede.llm")

MAX_ERROR_BODY_BYTES = 64 * 1024
T = TypeVar("T", bound=BaseModel)


class LLMError(RuntimeError):
    def __init__(self, code: str, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


class ExtractedMetadataPayload(BaseModel):
    title: str = ""
    authors: list[str] = Field(default_factory=list)
    venue: str = ""
    year: int | None = None
    doi: str = ""
    arxiv_id: str = ""
    abstract: str = ""


class WordTranslationPayload(BaseModel):
    lemma: str = ""
    phonetic: str = ""
    pos: str = ""
    meaning: str
    note: str = ""


class SelectionTranslationPayload(BaseModel):
    translation: str
    note: str = ""


def normalize_chat_url(base_url: str) -> str:
    cleaned = base_url.strip().rstrip("/")
    if not cleaned:
        raise LLMError("LLM_NOT_CONFIGURED", "OpenAI-compatible Base URL is not configured.", 400)
    if not (cleaned.startswith("http://") or cleaned.startswith("https://")):
        raise LLMError("LLM_INVALID_URL", "Base URL must start with http:// or https://.", 400)
    if cleaned.endswith("/chat/completions"):
        return cleaned
    if re.search(r"/v\d+(?:alpha\d*|beta\d*)?$", cleaned):
        return f"{cleaned}/chat/completions"
    return f"{cleaned}/v1/chat/completions"


def extract_json_object(raw_text: str) -> dict:
    """Strip reasoning blocks (<think>...</think>) and fenced markdown wrappers before decoding JSON."""
    text = re.sub(r"<think\b[^>]*>.*?</think>", "", raw_text, flags=re.IGNORECASE | re.DOTALL).strip()
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.IGNORECASE | re.DOTALL)
    if fence:
        text = fence.group(1).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start : end + 1]
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("Expected JSON object from model response")
    return data


def _extract_error_summary(raw_bytes: bytes, status_code: int) -> tuple[str, str]:
    clipped = raw_bytes[:MAX_ERROR_BODY_BYTES]
    code = f"HTTP_{status_code}"
    detail = f"Upstream provider returned HTTP {status_code}."
    try:
        parsed = json.loads(clipped.decode("utf-8", errors="replace"))
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                raw_code = err.get("code") or err.get("type") or err.get("status")
                if raw_code:
                    code = str(raw_code)[:64]
                msg = err.get("message")
                if isinstance(msg, str) and msg.strip():
                    detail = msg.strip()[:260]
            elif isinstance(err, str) and err.strip():
                detail = err.strip()[:260]
            elif parsed.get("message"):
                detail = str(parsed["message"]).strip()[:260]
    except Exception:
        pass
    return code, detail


class LLMClient:
    def __init__(self, timeout_seconds: float = 40.0) -> None:
        self.timeout_seconds = timeout_seconds

    async def _complete(
        self,
        settings: LLMSettings,
        *,
        task: str,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int,
    ) -> str:
        url = normalize_chat_url(settings.base_url)
        api_key = settings.api_key.strip()
        model = settings.model.strip()
        if not model:
            raise LLMError("LLM_NOT_CONFIGURED", "Model name is not configured.", 400)
        # Allow keyless local endpoints (e.g., Ollama / vLLM on loopback).
        host = (httpx.URL(url).host or "").lower()
        is_local = host in ("127.0.0.1", "localhost", "::1")
        if not api_key and not is_local:
            raise LLMError("LLM_NOT_CONFIGURED", "API key is not configured.", 400)

        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        # Deliberately omit sampling overrides (temperature/top_p) that conflict with some reasoning models.
        body = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "max_tokens": max_tokens,
            "stream": False,
        }

        started = time.monotonic()
        timeout = httpx.Timeout(connect=12.0, read=self.timeout_seconds, write=12.0, pool=12.0)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                resp = await client.post(url, headers=headers, json=body)
        except httpx.TimeoutException as exc:
            logger.warning("llm.timeout task=%s host=%s elapsed_ms=%d", task, host, int((time.monotonic() - started) * 1000))
            raise LLMError("LLM_TIMEOUT", "Model request timed out.", 504) from exc
        except httpx.HTTPError as exc:
            logger.warning("llm.network_error task=%s host=%s err=%s", task, host, type(exc).__name__)
            raise LLMError("LLM_NETWORK_ERROR", f"Could not reach model endpoint ({type(exc).__name__}).", 502) from exc

        elapsed_ms = int((time.monotonic() - started) * 1000)
        if resp.status_code >= 400:
            code, detail = _extract_error_summary(resp.content, resp.status_code)
            logger.warning(
                "llm.error task=%s host=%s status=%d code=%s body_bytes=%d elapsed_ms=%d",
                task, host, resp.status_code, code, len(resp.content), elapsed_ms,
            )
            http_status = 401 if resp.status_code in (401, 403) else 429 if resp.status_code == 429 else 502
            raise LLMError(code, detail, http_status)

        try:
            data = resp.json()
        except Exception as exc:
            logger.warning("llm.invalid_json task=%s host=%s elapsed_ms=%d", task, host, elapsed_ms)
            raise LLMError("LLM_BAD_RESPONSE", "Model endpoint returned non-JSON response.", 502) from exc

        # Detect HTTP 200 business error envelopes returned by certain compatible proxies.
        if isinstance(data, dict) and data.get("error"):
            code, detail = _extract_error_summary(resp.content, 200)
            logger.warning("llm.business_error task=%s host=%s code=%s elapsed_ms=%d", task, host, code, elapsed_ms)
            raise LLMError(code, detail, 502)

        choices = data.get("choices") if isinstance(data, dict) else None
        if not isinstance(choices, list) or not choices:
            raise LLMError("LLM_BAD_RESPONSE", "Model returned no completion choices.", 502)
        message = choices[0].get("message") if isinstance(choices[0], dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str) or not content.strip():
            raise LLMError("LLM_EMPTY_RESPONSE", "Model returned empty content.", 502)

        logger.info("llm.ok task=%s host=%s model=%s elapsed_ms=%d", task, host, model, elapsed_ms)
        return content

    async def _complete_json(
        self,
        settings: LLMSettings,
        *,
        task: str,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int,
        schema: type[T],
    ) -> T:
        raw = await self._complete(
            settings,
            task=task,
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            max_tokens=max_tokens,
        )
        try:
            obj = extract_json_object(raw)
            return schema.model_validate(obj)
        except Exception as exc:
            logger.warning("llm.schema_error task=%s err=%s", task, type(exc).__name__)
            raise LLMError("LLM_PARSE_ERROR", "Could not parse structured response from model.", 502) from exc

    async def test_connection(self, settings: LLMSettings) -> dict:
        started = time.monotonic()
        await self._complete(
            settings,
            task="test",
            system_prompt="Reply with the single word OK.",
            user_prompt="ping",
            max_tokens=16,
        )
        return {"ok": True, "latency_ms": int((time.monotonic() - started) * 1000)}

    async def extract_metadata(
        self, settings: LLMSettings, front_matter: str, pdf_meta: dict
    ) -> ExtractedMetadataPayload:
        system = (
            "You extract bibliographic metadata from the opening snippet of an academic paper. "
            "Return strictly valid JSON with keys: title (string), authors (array of full author names in order, "
            "without affiliation numbers or footnote symbols), venue (conference or journal name if explicitly stated, else empty string), "
            "year (4-digit integer or null), doi (string or empty), arxiv_id (string like 2305.12345 or empty), abstract (string or empty). "
            "Do not invent missing fields."
        )
        user = json.dumps(
            {
                "embedded_pdf_metadata": pdf_meta,
                "opening_text": front_matter[:2400],
            },
            ensure_ascii=False,
        )
        return await self._complete_json(
            settings,
            task="extract_metadata",
            system_prompt=system,
            user_prompt=user,
            max_tokens=600,
            schema=ExtractedMetadataPayload,
        )

    async def translate_word(
        self, settings: LLMSettings, *, word: str, sentence: str
    ) -> WordTranslationPayload:
        lang = settings.target_language.strip() or "简体中文"
        system = (
            f"You are an academic reading dictionary. Explain the clicked English word or short term strictly in {lang}, "
            "tailored to its meaning inside the given research sentence. "
            "Return strictly valid JSON with keys: lemma (dictionary base form), phonetic (IPA like /ˈmɪt.ɪ.ɡeɪt/, empty if phrase/acronym), "
            f"pos (short part-of-speech like n. / v. / adj.), meaning (direct, concise {lang} meaning in this context), "
            f"note (optional brief gloss in {lang} under 20 characters only if it is domain jargon, otherwise empty string; avoid filler phrases)."
        )
        user = f"Term: {word}\nSentence: {sentence}"
        return await self._complete_json(
            settings,
            task="translate_word",
            system_prompt=system,
            user_prompt=user,
            max_tokens=280,
            schema=WordTranslationPayload,
        )

    async def translate_selection(
        self, settings: LLMSettings, *, text: str, context: str = ""
    ) -> SelectionTranslationPayload:
        lang = settings.target_language.strip() or "简体中文"
        system = (
            f"You translate a user-selected phrase or sentence from an English academic paper into natural, precise {lang}. "
            "Preserve technical terminology accurately. Return strictly valid JSON with keys: "
            f"translation (the {lang} translation of ONLY the selected excerpt), "
            f"note (optional brief note in {lang} only if syntax or a term is genuinely tricky, otherwise empty string; keep tone plain and direct)."
        )
        user = f"Selected excerpt:\n{text}"
        if context and context.strip() != text.strip():
            user += f"\n\nSurrounding context (for disambiguation only, do not translate):\n{context[:1200]}"
        return await self._complete_json(
            settings,
            task="translate_selection",
            system_prompt=system,
            user_prompt=user,
            max_tokens=700,
            schema=SelectionTranslationPayload,
        )
