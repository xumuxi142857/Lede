from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends

from ..state import AppServices, get_services

router = APIRouter(prefix="/model", tags=["model"])


@router.get("/status")
def model_status(services: AppServices = Depends(get_services)) -> dict:
    return services.model_manager.get_status()


@router.post("/download")
async def trigger_model_download(services: AppServices = Depends(get_services)) -> dict:
    status = services.model_manager.get_status()
    if status["state"] in ("ready", "downloading"):
        return status

    async def _bg() -> None:
        try:
            await services.model_manager.ensure_model()
        except Exception:
            pass

    asyncio.create_task(_bg(), name="lede-model-download")
    await asyncio.sleep(0.05)
    return services.model_manager.get_status()
