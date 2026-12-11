from __future__ import annotations

import hashlib
import json

from fastapi import APIRouter, Depends, HTTPException

from ..db import utc_now
from ..models import SelectionTranslateRequest, WordTranslateRequest
from ..services.llm_client import LLMError
from ..state import AppServices, get_services

router = APIRouter(prefix="/translate", tags=["translate"])


def make_cache_key(kind: str, target_lang: str, source_text: str, context: str) -> tuple[str, str]:
    norm_src = " ".join(source_text.lower().split())
    norm_ctx = " ".join(context.lower().split())
    ctx_hash = hashlib.sha256(norm_ctx.encode("utf-8")).hexdigest()[:16]
    raw = f"{kind}|{target_lang.strip().lower()}|{norm_src}|{ctx_hash}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest(), ctx_hash


@router.post("/word")
async def translate_word(
    payload: WordTranslateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    settings = services.settings_store.load()
    target_lang = settings.llm.target_language.strip() or "简体中文"
    clean_word = payload.word.strip(" .,;:!?\"'()[]{}") or payload.word
    cache_key, ctx_hash = make_cache_key("word", target_lang, clean_word, payload.sentence)

    with services.db.connect() as conn:
        cached = conn.execute(
            "SELECT payload_json, model FROM translation_cache WHERE cache_key = ?", (cache_key,)
        ).fetchone()
    if cached is not None:
        data = json.loads(cached["payload_json"])
        return {
            "word": clean_word,
            **data,
            "target_lang": target_lang,
            "cached": True,
            "model": cached["model"],
        }

    try:
        result = await services.llm_client.translate_word(
            settings.llm, word=clean_word, sentence=payload.sentence
        )
    except LLMError as exc:
        raise HTTPException(
            status_code=exc.status_code, detail={"code": exc.code, "message": str(exc)}
        ) from exc

    dump = result.model_dump()
    with services.db.connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO translation_cache(
                cache_key, kind, target_lang, source_text, context_hash, payload_json, model, created_at
            ) VALUES (?, 'word', ?, ?, ?, ?, ?, ?)
            """,
            (
                cache_key,
                target_lang,
                clean_word,
                ctx_hash,
                json.dumps(dump, ensure_ascii=False),
                settings.llm.model,
                utc_now(),
            ),
        )
    return {
        "word": clean_word,
        **dump,
        "target_lang": target_lang,
        "cached": False,
        "model": settings.llm.model,
    }


@router.post("/selection")
async def translate_selection(
    payload: SelectionTranslateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    settings = services.settings_store.load()
    target_lang = settings.llm.target_language.strip() or "简体中文"
    cache_key, ctx_hash = make_cache_key("selection", target_lang, payload.text, payload.context)

    with services.db.connect() as conn:
        cached = conn.execute(
            "SELECT payload_json, model FROM translation_cache WHERE cache_key = ?", (cache_key,)
        ).fetchone()
    if cached is not None:
        data = json.loads(cached["payload_json"])
        return {
            "text": payload.text,
            **data,
            "target_lang": target_lang,
            "cached": True,
            "model": cached["model"],
        }

    try:
        result = await services.llm_client.translate_selection(
            settings.llm, text=payload.text, context=payload.context
        )
    except LLMError as exc:
        raise HTTPException(
            status_code=exc.status_code, detail={"code": exc.code, "message": str(exc)}
        ) from exc

    dump = result.model_dump()
    with services.db.connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO translation_cache(
                cache_key, kind, target_lang, source_text, context_hash, payload_json, model, created_at
            ) VALUES (?, 'selection', ?, ?, ?, ?, ?, ?)
            """,
            (
                cache_key,
                target_lang,
                payload.text,
                ctx_hash,
                json.dumps(dump, ensure_ascii=False),
                settings.llm.model,
                utc_now(),
            ),
        )
    return {
        "text": payload.text,
        **dump,
        "target_lang": target_lang,
        "cached": False,
        "model": settings.llm.model,
    }
