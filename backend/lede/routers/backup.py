from __future__ import annotations

import asyncio
import sqlite3
import zipfile
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from ..services.backup import create_backup_zip, restore_backup_zip
from ..state import AppServices, get_services

router = APIRouter(prefix="/backup", tags=["backup"])


def _safe_unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


@router.get("/export")
async def export_backup(
    background_tasks: BackgroundTasks,
    services: AppServices = Depends(get_services),
):
    services.config.ensure_dirs()
    tmp_zip = services.config.backups_tmp_dir / f"lede-backup-{uuid.uuid4().hex}.zip"
    try:
        async with services.job_queue.pause_lock():
            await asyncio.to_thread(create_backup_zip, services.config, services.db, tmp_zip)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    stamp = datetime.now().strftime("%Y%m%d-%H%M")
    background_tasks.add_task(_safe_unlink, tmp_zip)
    return FileResponse(
        path=str(tmp_zip),
        media_type="application/zip",
        filename=f"lede-backup-{stamp}.zip",
    )


@router.post("/restore")
async def restore_backup(
    request: Request,
    file: UploadFile = File(...),
    services: AppServices = Depends(get_services),
) -> dict:
    services.config.ensure_dirs()
    tmp_upload = services.config.backups_tmp_dir / f"upload-{uuid.uuid4().hex}.zip"
    try:
        with tmp_upload.open("wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                out.write(chunk)
        await file.close()
        async with services.job_queue.pause_lock():
            sync = request.app.state.github_sync
            if sync.config:
                sync.save({**sync.config, "auto": False})
            result = await asyncio.to_thread(restore_backup_zip, services.config, services.db, tmp_upload)
            services.db.recover_stranded_jobs()
            services.job_queue.resume_pending()
            return result
    except (ValueError, sqlite3.DatabaseError, zipfile.BadZipFile) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        _safe_unlink(tmp_upload)
