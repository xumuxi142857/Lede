from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

from ..config import AppConfig
from ..db import Database, sync_paper_fts, utc_now
from ..settings_store import SettingsStore
from .layout_detector import LayoutDetector
from .llm_client import LLMClient
from .metadata_enricher import EnrichedMetadata, enrich_paper_metadata
from .model_manager import ModelManager
from .pdf_parser import ScannedPdfError, parse_pdf_document

logger = logging.getLogger("lede.queue")


class ParseJobQueue:
    def __init__(
        self,
        *,
        config: AppConfig,
        db: Database,
        settings_store: SettingsStore,
        model_manager: ModelManager,
        detector: LayoutDetector,
        llm_client: LLMClient,
    ) -> None:
        self.config = config
        self.db = db
        self.settings_store = settings_store
        self.model_manager = model_manager
        self.detector = detector
        self.llm_client = llm_client
        self._queue: asyncio.Queue[str] = asyncio.Queue()
        self._worker: asyncio.Task | None = None
        self._pause_lock = asyncio.Lock()

    def start(self) -> None:
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._loop(), name="lede-parse-worker")

    async def stop(self) -> None:
        if self._worker is not None and not self._worker.done():
            self._worker.cancel()
            try:
                await self._worker
            except asyncio.CancelledError:
                pass

    def enqueue(self, paper_id: str) -> None:
        self._queue.put_nowait(paper_id)

    def pause_lock(self) -> asyncio.Lock:
        return self._pause_lock

    def _update_status(
        self,
        paper_id: str,
        status: str,
        progress: int,
        error_code: str = "",
        error: str = "",
    ) -> None:
        with self.db.connect() as conn:
            conn.execute(
                """
                UPDATE papers
                SET parse_status = ?, parse_progress = ?, parse_error_code = ?, parse_error = ?, updated_at = ?
                WHERE id = ?
                """,
                (status, progress, error_code, error, utc_now(), paper_id),
            )

    async def _loop(self) -> None:
        while True:
            paper_id = await self._queue.get()
            try:
                async with self._pause_lock:
                    await self._process_paper(paper_id)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.exception("queue.unhandled paper_id=%s", paper_id)
                self._update_status(paper_id, "failed", 0, "PARSE_ERROR", str(exc)[:400])
            finally:
                self._queue.task_done()

    async def _process_paper(self, paper_id: str) -> None:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT id, title, pdf_filename, arxiv_id FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
        if row is None:
            return

        paper_dir = self.config.paper_dir(paper_id)
        pdf_path = paper_dir / "source.pdf"
        if not pdf_path.is_file():
            self._update_status(paper_id, "failed", 0, "PDF_MISSING", "Source PDF file is missing.")
            return

        model_path = self.model_manager.find_ready_model(verify_hash=False)
        if model_path is None:
            self._update_status(paper_id, "downloading_model", 2)
            try:
                model_path = await self.model_manager.ensure_model()
            except Exception as exc:
                self._update_status(paper_id, "failed", 0, "MODEL_DOWNLOAD_FAILED", str(exc)[:400])
                return

        self._update_status(paper_id, "parsing", 5)
        settings = self.settings_store.load()
        last_pct = 5

        def report_progress(pct: int) -> None:
            nonlocal last_pct
            if pct - last_pct >= 5 or pct >= 85:
                last_pct = pct
                self._update_status(paper_id, "parsing", pct)

        try:
            parsed = await asyncio.to_thread(
                parse_pdf_document,
                paper_id=paper_id,
                pdf_path=pdf_path,
                paper_dir=paper_dir,
                model_path=model_path,
                detector=self.detector,
                panel_confidence=settings.parser.panel_confidence,
                on_progress=report_progress,
            )
        except ScannedPdfError as exc:
            self._update_status(paper_id, "failed", 0, exc.code, str(exc))
            return
        except Exception as exc:
            self._update_status(paper_id, "failed", 0, "PARSE_ERROR", str(exc)[:400])
            return

        blocks_file = paper_dir / "blocks.json"
        tmp_file = paper_dir / "blocks.json.tmp"
        tmp_file.write_text(
            json.dumps(parsed, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        tmp_file.replace(blocks_file)

        self._update_status(paper_id, "extracting_meta", 90)
        fallback_title = Path(row["pdf_filename"] or row["title"]).stem.replace("_", " ").strip() or row["title"]
        existing_meta = (
            EnrichedMetadata(arxiv_id=row["arxiv_id"])
            if row["arxiv_id"]
            else None
        )
        meta = await enrich_paper_metadata(
            front_matter=parsed.get("front_matter_text", ""),
            blocks=parsed.get("blocks", []),
            pdf_meta=parsed.get("pdf_metadata", {}),
            fallback_title=fallback_title,
            llm_settings=settings.llm,
            llm_client=self.llm_client,
            existing=existing_meta,
        )

        # Persist only if the paper was not deleted while parsing.
        self.save_parsed_result(paper_id, parsed, meta)

    def save_parsed_result(self, paper_id: str, parsed: dict, meta: EnrichedMetadata) -> None:
        first_author = meta.authors[0] if len(meta.authors) >= 1 else ""
        second_author = meta.authors[1] if len(meta.authors) >= 2 else ""
        with self.db.connect() as conn:
            exists = conn.execute("SELECT 1 FROM papers WHERE id = ?", (paper_id,)).fetchone()
            if not exists:
                return
            conn.execute(
                """
                UPDATE papers
                SET title = ?,
                    authors_json = ?,
                    first_author = ?,
                    second_author = ?,
                    venue = ?,
                    venue_short = ?,
                    year = ?,
                    doi = ?,
                    arxiv_id = ?,
                    abstract = ?,
                    meta_sources_json = ?,
                    page_count = ?,
                    body_text = ?,
                    parse_status = 'ready',
                    parse_progress = 100,
                    parse_error_code = '',
                    parse_error = '',
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    meta.title,
                    json.dumps(meta.authors, ensure_ascii=False),
                    first_author,
                    second_author,
                    meta.venue,
                    meta.venue_short,
                    meta.year,
                    meta.doi,
                    meta.arxiv_id,
                    meta.abstract,
                    json.dumps(meta.sources, ensure_ascii=False),
                    int(parsed.get("page_count", 0)),
                    parsed.get("plain_text", ""),
                    utc_now(),
                    paper_id,
                ),
            )
            sync_paper_fts(conn, paper_id)
