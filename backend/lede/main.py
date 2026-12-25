from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .config import FRONTEND_DIST_DIR, AppConfig, load_config, safe_resolve
from .db import Database
from .routers import annotations, backup, collections, library, model, papers, search, settings, sync, translate, vocab, zotero
from .services.backup import recover_interrupted_restore
from .services.cloud_sync import CloudSync
from .services.github_sync import GitHubSync
from .services.job_queue import ParseJobQueue
from .services.layout_detector import LayoutDetector
from .services.llm_client import LLMClient
from .services.model_manager import ModelManager
from .services.sample_loader import refresh_sample_words
from .settings_store import SettingsStore
from .state import AppServices

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)


# HTTPX includes the entire query string (including paper titles) in its INFO records.
logging.getLogger("httpx").setLevel(logging.WARNING)


class LibrarySnapshotGate:
    """Drain current API requests before a snapshot so no writer crosses a library swap."""

    def __init__(self, app):
        self.app = app
        self.condition = asyncio.Condition()
        self.exclusive = False
        self.active = 0

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "").rstrip("/")
        if scope["type"] != "http" or not path.startswith("/api/") or path == "/api/health":
            return await self.app(scope, receive, send)
        snapshot = path in {"/api/backup/restore", "/api/backup/export"}
        async with self.condition:
            await self.condition.wait_for(lambda: not self.exclusive)
            if snapshot:
                self.exclusive = True
                try:
                    await self.condition.wait_for(lambda: not self.active)
                except BaseException:
                    self.exclusive = False
                    self.condition.notify_all()
                    raise
            self.active += 1

        released = False

        async def release():
            nonlocal released
            async with self.condition:
                if released:
                    return
                released = True
                self.active -= 1
                if snapshot:
                    self.exclusive = False
                self.condition.notify_all()

        async def start_export(message):
            # The finished ZIP is immutable. A slow transfer or a native Save dialog
            # must not block note saves once the snapshot has been created.
            if message["type"] == "http.response.start":
                await release()
            await send(message)

        try:
            await self.app(scope, receive, start_export if path == "/api/backup/export" else send)
        finally:
            if not released:
                await release()


def create_app(config: AppConfig | None = None, frontend_dist: Path = FRONTEND_DIST_DIR) -> FastAPI:
    cfg = config or load_config()
    cfg.ensure_dirs()

    db = Database(cfg.db_path)
    settings_store = SettingsStore(cfg.settings_path)
    model_manager = ModelManager(
        models_dir=cfg.models_dir,
        env_model_path=cfg.layout_model_env_path,
        get_custom_path=lambda: settings_store.load().parser.custom_model_path,
        bundled_models_dir=cfg.bundled_models_dir,
    )
    detector = LayoutDetector()
    llm_client = LLMClient()
    job_queue = ParseJobQueue(
        config=cfg,
        db=db,
        settings_store=settings_store,
        model_manager=model_manager,
        detector=detector,
        llm_client=llm_client,
    )
    services = AppServices(
        config=cfg,
        db=db,
        settings_store=settings_store,
        model_manager=model_manager,
        detector=detector,
        llm_client=llm_client,
        job_queue=job_queue,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        cfg.ensure_dirs()
        recover_interrupted_restore(cfg)
        db.init_schema()
        refresh_sample_words(db)
        db.recover_stranded_jobs()
        job_queue.start()
        try:
            yield
        finally:
            await job_queue.stop()
            await asyncio.to_thread(_app.state.github_sync.on_exit)
            _app.state.cloud_sync.close()

    app = FastAPI(title="Lede", version=__version__, lifespan=lifespan)
    app.state.services = services
    app.state.github_sync = GitHubSync(cfg, db)
    app.state.cloud_sync = CloudSync(cfg, db)
    app.add_middleware(LibrarySnapshotGate)

    # Strict loopback CORS for Vite local development server only.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            f"http://127.0.0.1:{cfg.port}",
            f"http://localhost:{cfg.port}",
        ],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health", tags=["health"])
    def health() -> dict:
        return {"ok": True, "version": __version__}

    for r in (
        library.router,
        papers.router,
        collections.router,
        translate.router,
        vocab.router,
        zotero.router,
        annotations.router,
        search.router,
        settings.router,
        model.router,
        backup.router,
        sync.router,
        sync.cloud_router,
    ):
        app.include_router(r, prefix="/api")

    assets_dir = frontend_dist / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")

    if (frontend_dist / "index.html").is_file():
        index_html = (frontend_dist / "index.html").resolve()

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str):
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="Not found.")
            if full_path:
                try:
                    candidate = safe_resolve(frontend_dist, full_path)
                    if candidate != index_html and candidate.is_file():
                        return FileResponse(str(candidate))
                except ValueError:
                    pass
            # Only the HTML entry point selects this build's hashed JS and CSS.
            # A persistent WebView must not reuse it across in-place upgrades.
            return FileResponse(index_html, headers={"Cache-Control": "no-store"})

    return app


app = None if os.getenv("LEDE_SKIP_DEFAULT_APP") == "1" else create_app()
