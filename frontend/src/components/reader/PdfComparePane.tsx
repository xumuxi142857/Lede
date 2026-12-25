import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { wheelSteps, zoomAnchor } from './readerZoom';
import { PageNumber } from './PageNumber';
import { useI18n } from '../../i18n';

interface PdfDocLike {
  numPages: number;
  getPage: (n: number) => Promise<any>;
  destroy: () => Promise<void>;
}

interface PdfPageSlotProps {
  doc: PdfDocLike;
  pageNum: number;
  displayWidth: number;
  renderWidth: number;
  defaultRatio: number;
  shouldRender: boolean;
  highlightBbox: [number, number, number, number] | null;
  onMountEl: (pageNum: number, el: HTMLDivElement | null) => void;
}

/**
 * Individual continuous-scroll PDF page canvas using offscreen double-buffering so zooming or
 * dragging the split divider never flashes the page blank white.
 */
const PdfPageSlot = memo(function PdfPageSlot({
  doc,
  pageNum,
  displayWidth,
  renderWidth,
  defaultRatio,
  shouldRender,
  highlightBbox,
  onMountEl,
}: PdfPageSlotProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderedKeyRef = useRef('');
  const [ratio, setRatio] = useState(defaultRatio);

  useEffect(() => {
    setRatio(defaultRatio);
  }, [defaultRatio]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!shouldRender) {
      if (renderedKeyRef.current) {
        canvas.width = 0;
        canvas.height = 0;
        renderedKeyRef.current = '';
      }
      return;
    }

    // Avoid enormous backing stores at high zoom on HiDPI displays.
    const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(5_000_000 / (renderWidth ** 2 * ratio)));
    const key = `${renderWidth}@${dpr.toFixed(2)}`;
    if (renderedKeyRef.current === key) return;

    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    (async () => {
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const nextRatio = base.height / Math.max(1, base.width);
        if (Math.abs(nextRatio - ratio) > 0.005) setRatio(nextRatio);

        const scale = Math.max(0.25, renderWidth / Math.max(1, base.width));
        const viewport = page.getViewport({ scale });
        const pixelW = Math.max(1, Math.floor(viewport.width * dpr));
        const pixelH = Math.max(1, Math.floor(viewport.height * dpr));

        // Paint offscreen first, then blit onto the visible canvas in a single atomic draw.
        const offscreen = document.createElement('canvas');
        offscreen.width = pixelW;
        offscreen.height = pixelH;
        const offCtx = offscreen.getContext('2d', { alpha: false });
        if (!offCtx) return;
        offCtx.fillStyle = '#ffffff';
        offCtx.fillRect(0, 0, pixelW, pixelH);
        renderTask = page.render({ canvasContext: offCtx, viewport, transform: [dpr, 0, 0, dpr, 0, 0] });
        await renderTask!.promise;
        if (cancelled || !canvasRef.current) return;

        const target = canvasRef.current;
        target.width = pixelW;
        target.height = pixelH;
        const ctx = target.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.drawImage(offscreen, 0, 0);
          renderedKeyRef.current = key;
        }
        page.cleanup?.();
      } catch {
        // ignore cancellation errors triggered by quick zoom or fast scrolling
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNum, renderWidth, shouldRender, ratio]);

  const height = Math.max(120, Math.round(displayWidth * ratio));

  return (
    <div
      ref={(el) => onMountEl(pageNum, el)}
      data-pdf-page={pageNum}
      className="relative mx-auto overflow-hidden rounded-lg border border-[var(--border-strong)] bg-white shadow-[var(--shadow-sm)]"
      style={{ width: displayWidth, height }}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      <span className="pointer-events-none absolute right-2 bottom-1.5 rounded bg-black/45 px-1.5 py-0.5 text-[10px] tabular-nums text-white/90">
        {pageNum}
      </span>
      {highlightBbox && (
        <div
          className="pointer-events-none absolute rounded-sm border border-[var(--accent)] transition-all duration-200"
          style={{
            left: `${highlightBbox[0] / 10}%`,
            top: `${highlightBbox[1] / 10}%`,
            width: `${Math.max(1, (highlightBbox[2] - highlightBbox[0]) / 10)}%`,
            height: `${Math.max(1, (highlightBbox[3] - highlightBbox[1]) / 10)}%`,
            background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
          }}
        />
      )}
    </div>
  );
});

interface PdfComparePaneProps {
  paperId: string;
  width: number;
  syncedPageIdx: number;
  syncedBbox: [number, number, number, number] | null;
  syncSeq: number;
  onClose: () => void;
  preview?: boolean;
  onPageChange?: (pageIdx: number) => void;
}

export function PdfComparePane({
  paperId,
  width,
  syncedPageIdx,
  syncedBbox,
  syncSeq,
  onClose,
  preview = false,
  onPageChange,
}: PdfComparePaneProps) {
  const { t, lang } = useI18n();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const programmaticScrollUntilRef = useRef(0);

  const [doc, setDoc] = useState<PdfDocLike | null>(null);
  const [defaultRatio, setDefaultRatio] = useState(792 / 612);
  const [visiblePage, setVisiblePage] = useState(syncedPageIdx + 1);
  const [nearPages, setNearPages] = useState<Set<number>>(() => new Set([syncedPageIdx + 1, syncedPageIdx + 2]));
  const [zoom, setZoom] = useState(1);
  const [paneInnerW, setPaneInnerW] = useState(Math.max(260, width - 32));
  const [debouncedRenderW, setDebouncedRenderW] = useState(Math.max(260, width - 32));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    onPageChange?.(visiblePage - 1);
  }, [onPageChange, visiblePage]);

  // Track pane inner width smoothly (CSS stretches immediately; PDF re-rasterizes after 140ms settle).
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setPaneInnerW(Math.max(240, Math.floor(el.clientWidth - 32)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const displayWidth = Math.max(220, Math.round((preview ? Math.min(940, paneInnerW) : paneInnerW) * zoom));

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedRenderW(displayWidth), 140);
    return () => window.clearTimeout(timer);
  }, [displayWidth]);

  const zoomRef = useRef(1);
  const restoreZoom = useRef<(() => void) | undefined>(undefined);
  const resizePdf = useCallback((direction: number, event?: WheelEvent) => {
    const next = direction ? Math.max(0.65, Math.min(2.4, Math.round((zoomRef.current + direction * .1) * 100) / 100)) : 1;
    if (next === zoomRef.current) return;
    const area = bodyRef.current;
    if (area) restoreZoom.current = zoomAnchor(area, '[data-pdf-page]', event);
    zoomRef.current = next;
    setZoom(next);
  }, []);

  useLayoutEffect(() => {
    restoreZoom.current?.();
    restoreZoom.current = undefined;
  }, [zoom]);

  useLayoutEffect(() => {
    const el = bodyRef.current?.parentElement;
    if (!el) return;
    const step = wheelSteps();
    const onWheel = (e: WheelEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey || !e.deltaY) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = step(e);
      if (delta) resizePdf(delta, e);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [resizePdf]);

  useEffect(() => {
    let cancelled = false;
    let loadedDoc: PdfDocLike | null = null;
    let loadingTask: { destroy: () => Promise<void> } | null = null;
    setLoading(true);
    setError('');
    setDoc(null);

    (async () => {
      try {
        const [pdfjs, workerMod] = await Promise.all([
          // macOS 14's WebKit lacks some built-ins used by the modern PDF.js worker.
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ]);
        pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
        if (cancelled) return;
        const task = pdfjs.getDocument(`/api/papers/${encodeURIComponent(paperId)}/pdf`);
        loadingTask = task;
        const pdf = await task.promise;
        loadingTask = null;
        if (cancelled) {
          await pdf.destroy();
          return;
        }
        loadedDoc = pdf;
        try {
          const p1 = await pdf.getPage(1);
          const vp = p1.getViewport({ scale: 1 });
          if (!cancelled && vp.width > 0) setDefaultRatio(vp.height / vp.width);
          p1.cleanup?.();
        } catch {
          // keep US Letter default aspect ratio
        }
        if (cancelled) return;
        setDoc(pdf);
        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load PDF');
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      loadingTask?.destroy().catch(() => {});
      loadedDoc?.destroy().catch(() => {});
    };
  }, [paperId]);

  const scrollToPage = useCallback((pageNum: number, yFraction = 0, behavior: ScrollBehavior = 'smooth') => {
    const container = bodyRef.current;
    const pageEl = pageElsRef.current.get(pageNum);
    if (!container || !pageEl) return;
    const cRect = container.getBoundingClientRect();
    const pRect = pageEl.getBoundingClientRect();
    const offsetInPage = yFraction * pRect.height;
    const top = Math.max(0, container.scrollTop + (pRect.top - cRect.top) + offsetInPage - cRect.height * 0.18);
    programmaticScrollUntilRef.current = performance.now() + 450;
    container.scrollTo({ top, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : behavior });
    setVisiblePage(pageNum);
  }, []);

  // Align to the active reading block when opened or whenever the reader emits a new settled sync event.
  const initialAlignedRef = useRef(false);
  useEffect(() => {
    if (!doc) {
      initialAlignedRef.current = false;
      return;
    }
    const targetPage = Math.max(1, Math.min(doc.numPages, syncedPageIdx + 1));
    const yFrac = syncedBbox ? syncedBbox[1] / 1000 : 0;
    const instant = !initialAlignedRef.current;
    initialAlignedRef.current = true;
    const raf = window.requestAnimationFrame(() => {
      scrollToPage(targetPage, yFrac, instant ? 'auto' : 'smooth');
    });
    return () => window.cancelAnimationFrame(raf);
    // Intentionally keyed on doc + syncSeq so manual scrolling inside the PDF never snaps back abruptly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, syncSeq]);

  // Pre-render pages inside a generous vertical buffer and keep visible page badge in sync.
  useEffect(() => {
    const container = bodyRef.current;
    if (!container || !doc) return;

    const bufferObserver = new IntersectionObserver(
      (entries) => {
        setNearPages((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const p = Number((entry.target as HTMLElement).dataset.pdfPage);
            if (!p) continue;
            if (entry.isIntersecting && !next.has(p)) {
              next.add(p);
              changed = true;
            } else if (!entry.isIntersecting && next.has(p)) {
              next.delete(p);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root: container, rootMargin: '900px 0px 900px 0px' },
    );

    const visibility = new Map<number, number>();
    const activeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.pdfPage);
          if (entry.isIntersecting) visibility.set(page, entry.intersectionRatio);
          else visibility.delete(page);
        }
        if (performance.now() < programmaticScrollUntilRef.current) return;
        let bestPage = -1;
        let bestRatio = 0;
        for (const [page, ratio] of visibility) {
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestPage = page;
          }
        }
        if (bestPage > 0) setVisiblePage(bestPage);
      },
      { root: container, threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] },
    );

    for (const el of pageElsRef.current.values()) {
      bufferObserver.observe(el);
      activeObserver.observe(el);
    }
    return () => {
      bufferObserver.disconnect();
      activeObserver.disconnect();
    };
  }, [doc]);

  const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageElsRef.current.set(pageNum, el);
    else pageElsRef.current.delete(pageNum);
  }, []);

  const numPages = doc?.numPages ?? 0;
  const pageNumbers = Array.from({ length: numPages }, (_, i) => i + 1);

  return (
    <aside style={{ width: preview ? '100%' : width }} className={`lede-reader-pdf ${preview ? 'lede-reader-pdf-preview min-h-0 flex-1' : 'h-full shrink-0'} flex min-w-0 flex-col overflow-hidden bg-[var(--shell)]`}>
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 text-[12px]">
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <button
            type="button"
            disabled={visiblePage <= 1}
            onClick={() => scrollToPage(Math.max(1, visiblePage - 1))}
            title={t.reader.pdfPrev}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          {numPages > 0 ? <PageNumber page={visiblePage} total={numPages}
            onJump={page => scrollToPage(page, 0, 'instant')} /> : '—'}
          <button
            type="button"
            disabled={visiblePage >= numPages}
            onClick={() => scrollToPage(Math.min(numPages, visiblePage + 1))}
            title={t.reader.pdfNext}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <span className="hidden truncate px-2 text-[11px] text-[var(--ink-faint)] lg:inline">
          {preview ? t.reader.comparePdf : t.reader.pdfSyncTip}
        </span>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => resizePdf(-1)}
            disabled={zoom <= .65}
            aria-label={lang === 'zh' ? '缩小原 PDF' : 'Zoom out'}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => resizePdf(0)}
            title={lang === 'zh' ? '恢复原 PDF 大小' : 'Reset zoom'}
            className="rounded px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => resizePdf(1)}
            disabled={zoom >= 2.4}
            aria-label={lang === 'zh' ? '放大原 PDF' : 'Zoom in'}
            className="rounded p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {!preview && <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'zh' ? '关闭原 PDF' : 'Close PDF pane'}
            className="ml-1 rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>}
        </div>
      </div>

      <div ref={bodyRef} className="lede-scroll flex-1 overflow-auto p-4">
        {loading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t.reader.pdfLoading}
          </div>
        ) : error ? (
          <div className="rounded-lg bg-[var(--danger-soft)] p-3 text-[12.5px] text-[var(--danger)]">{error}</div>
        ) : (
          doc && (
            <div className="space-y-4 pb-8">
              {pageNumbers.map((pNum) => {
                const keepRendered =
                  nearPages.has(pNum) || Math.abs(pNum - visiblePage) <= 1;
                return (
                  <PdfPageSlot
                    key={pNum}
                    doc={doc}
                    pageNum={pNum}
                    displayWidth={displayWidth}
                    renderWidth={debouncedRenderW}
                    defaultRatio={defaultRatio}
                    shouldRender={keepRendered}
                    highlightBbox={pNum === syncedPageIdx + 1 ? syncedBbox : null}
                    onMountEl={registerPageEl}
                  />
                );
              })}
            </div>
          )
        )}
      </div>
    </aside>
  );
}
