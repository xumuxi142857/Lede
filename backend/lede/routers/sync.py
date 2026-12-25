from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from ..services.github_store import SyncError


def require_loopback(request: Request):
    allowed = {"127.0.0.1", "::1", "localhost", "testserver", "testclient"}
    origin = request.headers.get("origin")
    if (not request.client or request.client.host not in allowed or request.url.hostname not in allowed
            or (origin and urlsplit(origin).hostname not in allowed)):
        raise HTTPException(403, "local")


def local_sync(request: Request, _=Depends(require_loopback)):
    return request.app.state.github_sync


router = APIRouter(prefix="/sync", tags=["sync"])


@router.get("/status")
def status(sync=Depends(local_sync)):
    return sync.status()


@router.post("/{action}")
async def sync_action(action: str, request: Request, sync=Depends(local_sync)):
    if action not in {"connect", "options", "disconnect", "run", "resolve", "undo"}:
        raise HTTPException(404, "invalid")
    payload = await private_json(request)
    if action in {"connect", "options"} and payload.get("auto") and await run_in_threadpool(request.app.state.cloud_sync.automatic):
        raise HTTPException(409, "cloud")
    try:
        await run_in_threadpool(sync.perform, action, payload)
    except SyncError as exc:
        raise HTTPException(409 if str(exc) == "busy" else 400, str(exc)) from None
    return await run_in_threadpool(sync.status)


async def private_json(request):
    # Never echo input credentials in FastAPI validation errors.
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(415, "invalid")
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise ValueError()
        return payload
    except ValueError:
        raise HTTPException(400, "invalid") from None


cloud_router = APIRouter(prefix="/cloud", tags=["cloud"], dependencies=[Depends(require_loopback)])


@cloud_router.get("/status")
def cloud_status(request: Request):
    return request.app.state.cloud_sync.status()


@cloud_router.post("/{action}")
async def cloud_action(action: str, request: Request):
    if action not in {"login", "signup", "verify", "logout", "options", "run", "forget", "resolve", "undo"}:
        raise HTTPException(404, "invalid")
    payload = await private_json(request)
    sync = request.app.state.cloud_sync
    if action in {"options", "run", "resolve"} and request.app.state.github_sync.config.get("auto"):
        raise HTTPException(409, "github")
    try:
        await run_in_threadpool(sync.perform, action, payload)
    except SyncError as exc:
        raise HTTPException(409 if str(exc) == "busy" else 400, str(exc)) from None
    return await run_in_threadpool(sync.status)
