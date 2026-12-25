from __future__ import annotations

import asyncio
import json
import logging
import shutil
import sqlite3
import tempfile
import threading
from pathlib import Path

from ..config import AppConfig
from ..db import Database, sync_paper_fts, utc_now
from ..settings_store import SettingsStore
from .layout_detector import LayoutDetector
from .llm_client import LLMClient
from .metadata_enricher import EnrichedMetadata, metadata_from_document
from .model_manager import ModelManager
from .pdf_parser import ScannedPdfError, parse_pdf_document

logger = logging.getLogger("lede.queue")


class AnnotationConflict(Exception):
    """A reparse could not unambiguously retain an annotation's text and offsets."""


def _preserve_anchors(conn: sqlite3.Connection, paper_id: str, old_path: Path, parsed: dict) -> None:
    # Browser offsets count UTF-16 code units. Moving an exact block is safe;
    # guessing offsets in changed text is not. Reject ambiguous migrations.
    anchors = [
        (table, row["id"], row["block_id"])
        for table in ("highlights", "pinned_translations", "vocab_entries")
        for row in conn.execute(f"SELECT id, block_id FROM {table} WHERE paper_id = ?", (paper_id,))
    ]
    if not anchors:
        return
    old = json.loads(old_path.read_text(encoding="utf-8")) if old_path.is_file() else {}
    before = {b["id"]: b for b in old.get("blocks", [])}
    after = {b["id"]: b for b in parsed["blocks"]}
    for table, anchor_id, block_id in anchors:
        previous = before.get(block_id, {})
        text = previous.get("text") or previous.get("caption")
        if text and text == (after.get(block_id, {}).get("text") or after.get(block_id, {}).get("caption")):
            continue
        matches = [
            b["id"] for b in after.values()
            if text and b["page_idx"] == previous.get("page_idx")
            and (b.get("text") or b.get("caption")) == text
        ]
        if len(matches) != 1:
            raise AnnotationConflict("Reparse would move annotations. The previous document was preserved.")
        conn.execute(f"UPDATE {table} SET block_id = ? WHERE id = ?", (matches[0], anchor_id))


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
        self._queue: asyncio.Queue[tuple[str, threading.Event]] = asyncio.Queue()
        self._metadata: asyncio.Queue[tuple[str, threading.Event]] = asyncio.Queue()
        self._pending: dict[str, threading.Event] = {}
        self._lookup: tuple[str, asyncio.Task] | None = None
        self._open_pdf: tuple[str, asyncio.Event] | None = None
        self._workers: list[asyncio.Task] = []
        self._pause_lock = asyncio.Lock()
        self.generation = 0

    def start(self) -> None:
        if self._workers:
            return
        self.resume_pending()
        self._workers = [
            asyncio.create_task(self._loop(), name="lede-parse-worker"),
            asyncio.create_task(self._metadata_loop(), name="lede-metadata-worker"),
        ]

    def resume_pending(self) -> None:
        """Rebuild work from SQLite after startup or a restore under pause_lock."""
        self.generation += 1
        if self._lookup:
            self._lookup[1].cancel()
        for flag in self._pending.values():
            flag.set()
        self._pending.clear()
        with self.db.connect() as conn:
            rows = conn.execute(
                "SELECT id, parse_status FROM papers WHERE parse_status = 'queued' OR "
                "(parse_status = 'ready' AND (online_metadata OR llm_metadata)) ORDER BY created_at, rowid"
            ).fetchall()
        for row in rows:
            self.enqueue(row["id"], metadata_only=row["parse_status"] == "ready")

    async def stop(self) -> None:
        for flag in self._pending.values():
            flag.set()
        for task in self._workers:
            task.cancel()
        await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()
        # A TestClient or desktop restart may create a fresh event loop.
        self._queue = asyncio.Queue()
        self._metadata = asyncio.Queue()
        self._pause_lock = asyncio.Lock()

    def enqueue(self, paper_id: str, *, metadata_only: bool = False) -> None:
        self._invalidate(paper_id)
        flag = self._pending[paper_id] = threading.Event()
        queue = self._metadata if metadata_only else self._queue
        queue.put_nowait((paper_id, flag))

    def _invalidate(self, paper_id: str) -> None:
        flag = self._pending.pop(paper_id, None)
        if flag:
            flag.set()
        if self._lookup and self._lookup[0] == paper_id:
            self._lookup[1].cancel()

    def cancel(self, paper_id: str) -> None:
        self._invalidate(paper_id)
        self._fail(paper_id, "CANCELLED", "Parsing was cancelled.")

    async def release_pdf(self, paper_id: str) -> None:
        """Close any in-flight PDFium handle before removing a paper on Windows."""
        self._invalidate(paper_id)
        if self._open_pdf and self._open_pdf[0] == paper_id:
            await self._open_pdf[1].wait()

    def pause_lock(self) -> asyncio.Lock:
        return self._pause_lock

    def _fail(self, paper_id: str, code: str, message: str) -> None:
        preserved = (self.config.paper_dir(paper_id) / "blocks.json").is_file()
        if preserved and code not in ("CANCELLED", "ANNOTATION_CONFLICT"):
            code = "REPARSE_FAILED"
        with self.db.connect() as conn:
            conn.execute(
                """UPDATE papers SET parse_status=?, parse_progress=?, parse_error_code=?, parse_error=?,
                       online_metadata=0, llm_metadata=0, updated_at=?
                   WHERE id=? AND (parse_status IN ('queued','downloading_model','parsing','extracting_meta')
                       OR online_metadata OR llm_metadata)""",
                ("ready" if preserved else "failed", 100 if preserved else 0, code, message[:400], utc_now(), paper_id),
            )

    def _update_status(self, paper_id: str, status: str, progress: int) -> None:
        # A late page callback must not resurrect a cancelled job, including
        # when the user has already retried it and its new state is queued.
        with self.db.connect() as conn:
            conn.execute(
                """UPDATE papers SET parse_status=?, parse_progress=?, updated_at=?
                   WHERE id=? AND (parse_status='parsing' OR (? <= 5 AND parse_status IN ('queued','downloading_model')))""",
                (status, progress, utc_now(), paper_id, progress),
            )

    async def _loop(self) -> None:
        while True:
            paper_id, flag = await self._queue.get()
            metadata_pending = False
            try:
                async with self._pause_lock:
                    if not flag.is_set():
                        metadata_pending = await self._process_paper(paper_id, flag)
                    if metadata_pending:
                        self._metadata.put_nowait((paper_id, flag))
            except Exception as exc:
                if not flag.is_set():
                    code = "PARSE_ERROR"
                    if isinstance(exc, ScannedPdfError):
                        code = exc.code
                    elif isinstance(exc, AnnotationConflict):
                        code = "ANNOTATION_CONFLICT"
                    else:
                        logger.exception("queue.unhandled paper_id=%s", paper_id)
                    self._fail(paper_id, code, str(exc))
            finally:
                if not metadata_pending and self._pending.get(paper_id) is flag:
                    del self._pending[paper_id]
                self._queue.task_done()

    async def _process_paper(self, paper_id: str, flag: threading.Event) -> bool:
        with self.db.connect() as conn:
            row = conn.execute("SELECT * FROM papers WHERE id=? AND parse_status='queued'", (paper_id,)).fetchone()
        if row is None:
            return False
        paper_dir = self.config.paper_dir(paper_id)
        pdf_path = paper_dir / "source.pdf"
        if not pdf_path.is_file():
            self._fail(paper_id, "PDF_MISSING", "Source PDF file is missing.")
            return False

        model_path = await asyncio.to_thread(self.model_manager.find_ready_model, verify_hash=False)
        if flag.is_set():
            return False
        if model_path is None:
            self._update_status(paper_id, "downloading_model", 2)
            try:
                model_path = await self.model_manager.ensure_model()
            except Exception as exc:
                if not flag.is_set():
                    self._fail(paper_id, "MODEL_DOWNLOAD_FAILED", str(exc))
                return False
        if flag.is_set():
            return False

        self._update_status(paper_id, "parsing", 5)
        settings = self.settings_store.load()
        last_pct = 5

        def report_progress(pct: int) -> None:
            nonlocal last_pct
            if flag.is_set():
                raise InterruptedError()
            if pct - last_pct >= 5 or pct >= 85:
                last_pct = pct
                self._update_status(paper_id, "parsing", pct)

        with tempfile.TemporaryDirectory(dir=self.config.backups_tmp_dir, prefix="parse-") as tmp:
            staging = Path(tmp)
            closed = asyncio.Event()
            self._open_pdf = (paper_id, closed)
            work = asyncio.create_task(asyncio.to_thread(
                parse_pdf_document, paper_id=paper_id, pdf_path=pdf_path, paper_dir=staging,
                model_path=model_path, detector=self.detector,
                panel_confidence=settings.parser.panel_confidence, on_progress=report_progress,
            ))
            try:
                parsed = await asyncio.shield(work)
            except asyncio.CancelledError:
                # Let the PDF thread close its handles before removing staging.
                flag.set()
                await asyncio.gather(work, return_exceptions=True)
                raise
            finally:
                self._open_pdf = None
                closed.set()
            if flag.is_set():
                return False
            if not parsed.get("blocks"):
                raise ValueError("No readable content was detected in this PDF.")
            meta = await metadata_from_document(
                row, parsed, settings.llm, self.llm_client, pdf_path=pdf_path, parsing=True
            )
            return self._publish(paper_id, parsed, meta, staging)

    def _publish(self, paper_id: str, parsed: dict, meta: EnrichedMetadata, staging: Path) -> bool:
        paper_dir = self.config.paper_dir(paper_id)
        blocks = paper_dir / "blocks.json"
        assets = paper_dir / "assets"
        new_doc = staging / "blocks.json"
        old_doc = staging / "previous.json"
        new_doc.write_text(json.dumps(parsed, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        swapped = False
        try:
            with self.db.connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute("SELECT * FROM papers WHERE id=? AND parse_status='parsing'", (paper_id,)).fetchone()
                if row is None:
                    return False
                _preserve_anchors(conn, paper_id, blocks, parsed)
                meta.save(conn, row)
                conn.execute(
                    """UPDATE papers SET page_count=?, body_text=?, parse_status='ready',
                           parse_progress=100, parse_error_code='', parse_error='' WHERE id=?""",
                    (int(parsed.get("page_count", 0)), parsed.get("plain_text", ""), paper_id),
                )
                sync_paper_fts(conn, paper_id)
                assets.mkdir(exist_ok=True)
                if blocks.exists():
                    shutil.copyfile(blocks, old_doc)
                # Only new, content-addressed crops are added. The old document
                # and all of its image URLs remain valid until publication.
                names = set()
                for source in (staging / "assets").glob("*.png"):
                    names.add(source.name)
                    target = assets / source.name
                    if not target.exists():
                        source.replace(target)
                new_doc.replace(blocks)
                swapped = True
        except Exception:
            if swapped:
                if old_doc.exists():
                    old_doc.replace(blocks)
                else:
                    blocks.unlink(missing_ok=True)
            raise
        for obsolete in assets.glob("p*-*.png"):
            if obsolete.name not in names:
                try:
                    obsolete.unlink(missing_ok=True)
                except OSError:
                    logger.info("Deferring cleanup of a busy crop for %s", paper_id)
        return bool(row["online_metadata"] or row["llm_metadata"])

    async def _metadata_loop(self) -> None:
        # Keep optional network work off the PDF worker. Queue only IDs, not
        # document bodies, so a slow service cannot retain entire import batches.
        while True:
            paper_id, flag = await self._metadata.get()
            try:
                if flag.is_set():
                    continue
                with self.db.connect() as conn:
                    row = conn.execute("SELECT * FROM papers WHERE id=? AND parse_status='ready'", (paper_id,)).fetchone()
                if row is None:
                    continue
                meta = None
                try:
                    path = self.config.paper_dir(paper_id) / "blocks.json"
                    pdf_file = self.config.paper_dir(paper_id) / "source.pdf"
                    parsed = json.loads(path.read_text(encoding="utf-8"))
                    lookup = asyncio.create_task(metadata_from_document(
                        row, parsed, self.settings_store.load().llm, self.llm_client,
                        pdf_path=pdf_file,
                        online_metadata=bool(row["online_metadata"]), llm_metadata=bool(row["llm_metadata"]),
                    ))
                    self._lookup = (paper_id, lookup)
                    try:
                        meta = await lookup
                    except asyncio.CancelledError:
                        # Cancelling a paper must not cancel the shared worker.
                        if asyncio.current_task().cancelling():
                            raise
                        continue
                    finally:
                        self._lookup = None
                except Exception:
                    logger.warning("Optional metadata lookup failed for %s", paper_id)
                async with self._pause_lock:
                    if flag.is_set():
                        continue
                    with self.db.connect() as conn:
                        conn.execute("BEGIN IMMEDIATE")
                        current = conn.execute(
                            "SELECT * FROM papers WHERE id=? AND parse_status='ready'", (paper_id,)
                        ).fetchone()
                        if current is None:
                            continue
                        if meta is not None:
                            meta.save(conn, current)
                            sync_paper_fts(conn, paper_id)
                        conn.execute("UPDATE papers SET online_metadata=0, llm_metadata=0 WHERE id=?", (paper_id,))
            except Exception:
                logger.exception("queue.metadata paper_id=%s", paper_id)
            finally:
                if self._pending.get(paper_id) is flag:
                    del self._pending[paper_id]
                self._metadata.task_done()
