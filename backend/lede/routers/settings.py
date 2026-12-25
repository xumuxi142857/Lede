from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query

from .. import __version__, config as app_config
from ..models import DataDirUpdateRequest, SettingsUpdateRequest, TestLLMRequest
from ..services.llm_client import LLMError
from ..services.update_checker import check_for_updates
from ..settings_store import LLMSettings, is_masked_placeholder
from ..state import AppServices, get_services
from ..win_shell import open_directory, pick_directory

router = APIRouter(prefix="/settings", tags=["settings"])


def _enrich_settings_response(services: AppServices, public: dict) -> dict:
    active_dir = services.config.data_dir.resolve()
    configured = app_config.read_configured_data_dir() if app_config.can_change_data_dir() else None
    pending_dir = str(configured) if configured is not None and configured != active_dir else None
    public["app_version"] = __version__
    public["data_dir"] = str(active_dir)
    public["data_dir_source"] = services.config.data_dir_source
    public["can_change_data_dir"] = app_config.can_change_data_dir()
    public["can_pick_data_dir"] = sys.platform in ("win32", "darwin") and app_config.can_change_data_dir()
    public["pending_data_dir"] = pending_dir
    public["model_status"] = services.model_manager.get_status()
    return public


@router.get("")
def get_settings(services: AppServices = Depends(get_services)) -> dict:
    public = services.settings_store.to_public_dict()
    return _enrich_settings_response(services, public)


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
        auto_online_metadata=payload.auto_online_metadata,
        auto_llm_metadata=payload.auto_llm_metadata,
    )
    public = services.settings_store.to_public_dict(updated)
    return _enrich_settings_response(services, public)


@router.get("/check-update")
async def check_update(force: bool = Query(default=False)) -> dict:
    return await check_for_updates(force=force)


@router.post("/open-data-dir")
def open_data_dir(services: AppServices = Depends(get_services)) -> dict:
    try:
        services.config.ensure_dirs()
        open_directory(services.config.data_dir)
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail={"code": "OPEN_DIR_FAILED", "message": str(exc)}
        ) from exc
    return {"ok": True, "data_dir": str(services.config.data_dir.resolve())}


@router.post("/pick-data-dir")
async def pick_data_dir(services: AppServices = Depends(get_services)) -> dict:
    if not app_config.can_change_data_dir():
        raise HTTPException(
            status_code=400,
            detail={
                "code": "DATA_DIR_LOCKED",
                "message": "Data directory can only be changed from the packaged desktop app when LEDE_DATA_DIR is unset.",
            },
        )
    if sys.platform not in ("win32", "darwin"):
        raise HTTPException(
            status_code=400,
            detail={"code": "UNSUPPORTED_PLATFORM", "message": "Native folder picker requires Windows or macOS."},
        )
    lang = services.settings_store.load().preferences.language
    title = "选择 Lede 数据保存目录" if lang == "zh" else "Choose Lede data folder"
    try:
        chosen = await asyncio.to_thread(pick_directory, title, services.config.data_dir)
    except Exception as exc:
        raise HTTPException(
            status_code=500, detail={"code": "PICK_DIR_FAILED", "message": str(exc)}
        ) from exc
    return {"cancelled": chosen is None, "path": chosen}


@router.post("/data-dir")
async def change_data_dir(
    payload: DataDirUpdateRequest,
    services: AppServices = Depends(get_services),
) -> dict:
    if not app_config.can_change_data_dir():
        raise HTTPException(
            status_code=400,
            detail={
                "code": "DATA_DIR_LOCKED",
                "message": "Data directory can only be changed from the packaged desktop app when LEDE_DATA_DIR is unset.",
            },
        )
    raw = payload.path.strip().strip('"')
    candidate = Path(raw).expanduser()
    if not raw or not candidate.is_absolute():
        raise HTTPException(
            status_code=400,
            detail={"code": "INVALID_PATH", "message": "Please provide an absolute folder path."},
        )
    try:
        target = candidate.resolve()
    except OSError as exc:
        raise HTTPException(
            status_code=400, detail={"code": "INVALID_PATH", "message": str(exc)}
        ) from exc

    active = services.config.data_dir.resolve()
    if target == active:
        app_config.write_configured_data_dir(target)
        public = services.settings_store.to_public_dict()
        return _enrich_settings_response(services, public)

    if payload.copy_existing and (active in target.parents or target in active.parents):
        raise HTTPException(
            status_code=400,
            detail={
                "code": "NESTED_DATA_DIR",
                "message": "Choose a folder outside the current data directory when copying existing files.",
            },
        )

    if payload.copy_existing and app_config.has_library_files(target):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "TARGET_HAS_DATA",
                "message": "Selected folder already contains a Lede library (lede.db). Uncheck copy to switch without overwriting it.",
            },
        )

    try:
        app_config.ensure_writable_dir(target)
        # Snapshot at next startup, after the last pending note and parser writes have stopped.
        app_config.write_configured_data_dir(target, copy_from=active if payload.copy_existing else None)
    except OSError as exc:
        raise HTTPException(
            status_code=400, detail={"code": "DATA_DIR_WRITE_FAILED", "message": str(exc)}
        ) from exc

    public = services.settings_store.to_public_dict()
    return _enrich_settings_response(services, public)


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
