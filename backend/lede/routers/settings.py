from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from ..models import SettingsUpdateRequest, TestLLMRequest
from ..services.llm_client import LLMError
from ..settings_store import LLMSettings, is_masked_placeholder
from ..state import AppServices, get_services

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("")
def get_settings(services: AppServices = Depends(get_services)) -> dict:
    public = services.settings_store.to_public_dict()
    public["data_dir"] = str(services.config.data_dir)
    public["model_status"] = services.model_manager.get_status()
    return public


@router.put("")
def update_settings(
    payload: SettingsUpdateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    updated = services.settings_store.update_from_payload(
        active_provider=payload.active_provider,
        provider_id=payload.provider_id,
        llm_base_url=payload.llm_base_url,
        llm_api_key=payload.llm_api_key,
        clear_api_key=payload.clear_api_key,
        llm_model=payload.llm_model,
        llm_target_language=payload.llm_target_language,
        custom_model_path=payload.custom_model_path,
        panel_confidence=payload.panel_confidence,
        language=payload.language,
        theme=payload.theme,
    )
    public = services.settings_store.to_public_dict(updated)
    public["data_dir"] = str(services.config.data_dir)
    public["model_status"] = services.model_manager.get_status()
    return public


@router.post("/test-llm")
async def test_llm(
    payload: TestLLMRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    all_settings = services.settings_store.load()
    saved_profile = services.settings_store.get_provider_profile(
        payload.provider_id or all_settings.active_provider
    )
    raw_key = payload.api_key.strip() if payload.api_key is not None else ""
    effective_key = saved_profile.api_key if (not raw_key or is_masked_placeholder(raw_key)) else raw_key
    candidate = LLMSettings(
        base_url=(payload.base_url.strip() if payload.base_url is not None and payload.base_url.strip() else saved_profile.base_url),
        api_key=effective_key,
        model=(payload.model.strip() if payload.model is not None and payload.model.strip() else saved_profile.model),
        target_language=all_settings.llm.target_language,
    )
    try:
        return await services.llm_client.test_connection(candidate)
    except LLMError as exc:
        raise HTTPException(
            status_code=exc.status_code, detail={"code": exc.code, "message": str(exc)}
        ) from exc
