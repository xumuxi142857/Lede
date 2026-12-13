import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  BookMarked,
  BookOpen,
  BookText,
  ChevronRight,
  Columns2,
  FileText,
  FolderMinus,
  HelpCircle,
  Highlighter,
  Loader2,
  Plus,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  Collection,
  ParseJob,
  LibraryCounts,
  ModelStatus,
  Paper,
  ReadingStatus,
  SearchHit,
  TagItem,
  ThemeId,
  UpdateCheckResult,
} from '../api/types';
import { CollectionNoteCard } from '../components/library/CollectionNoteCard';
import { collectionColorHex } from '../components/library/collectionColors';
import { LibrarySidebar, type LibraryFilter } from '../components/library/LibrarySidebar';
import { PaperMetaDrawer } from '../components/library/PaperMetaDrawer';
import { ImportModal } from '../components/modals/ImportModal';
import { flushNoteDrafts } from '../components/notes/useNoteDraft';
import { flushReadingPositions } from '../components/reader/readingPosition';
import { applyJobs, isPending, searchTarget, type DroppedBatch } from '../components/library/libraryState';
import { ResizableHandle } from '../components/ui/ResizableHandle';
import { ShortcutsModal } from '../components/ui/ShortcutsModal';
import { useI18n } from '../i18n';

export interface OpenPaperOptions {
  panel?: 'note' | 'highlights';
  openPdf?: boolean;
  blockId?: string | null;
  title?: string;
}

interface LibraryPageProps {
  isActive?: boolean;
  onOpenPaper: (paperId: string, opts?: OpenPaperOptions) => void;
  onOpenVocab: (paperId?: string) => void;
  onOpenSettings: (focusApiKey?: boolean) => void;
  onPaperDeleted?: (paperId: string) => void;
  onBackgroundPaperReady?: (paperId: string, title: string) => void;
  showLlmGuide?: boolean;
  onDismissLlmGuide?: () => void;
  modelStatus: ModelStatus | null;
  updateInfo?: UpdateCheckResult | null;
  onDismissUpdate?: (version: string) => void;
  refreshSignal: number;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
}

type StatusOverlay = 'all' | ReadingStatus | 'starred';

const PAGE_SIZE = 50;

function renderSnippet(raw: string, query: string) {
  if (!raw.includes('[[H]]') && query) {
    const index = raw.toLowerCase().indexOf(query.toLowerCase());
    if (index >= 0) {
      const end = index + query.length;
      return <>{raw.slice(0, index)}<mark className="rounded bg-[var(--hl-amber)] px-0.5 text-[var(--ink)]">{raw.slice(index, end)}</mark>{raw.slice(end)}</>;
    }
  }
  const parts = raw.split(/(\[\[H\]\].*?\[\[\/H\]\])/g);
  return parts.map((p, idx) =>
    p.startsWith('[[H]]') && p.endsWith('[[/H]]') ? (
      <mark key={idx} className="rounded bg-[var(--hl-amber)] px-0.5 text-[var(--ink)]">
        {p.slice(5, -6)}
      </mark>
    ) : (
      <span key={idx}>{p}</span>
    ),
  );
}

const NEXT_STATUS: Record<ReadingStatus, ReadingStatus> = {
  unread: 'reading',
  reading: 'done',
  done: 'unread',
};

export function LibraryPage({
  isActive = true,
  onOpenPaper,
  onOpenVocab,
  onOpenSettings,
  onPaperDeleted,
  onBackgroundPaperReady,
  showLlmGuide = false,
  onDismissLlmGuide,
  modelStatus,
  updateInfo = null,
  onDismissUpdate,
  refreshSignal,
  theme,
  onThemeChange,
}: LibraryPageProps) {
  const { t, lang } = useI18n();
  const zh = lang === 'zh';
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem('lede.libSidebarW'));
    return raw >= 190 && raw <= 360 ? raw : 246;
  });
  const [filter, setFilter] = useState<LibraryFilter>({ kind: 'all' });
  const [statusOverlay, setStatusOverlay] = useState<StatusOverlay>('all');
  const [sort, setSort] = useState('created_desc');
  const [papers, setPapers] = useState<Paper[]>([]);
  const [counts, setCounts] = useState<LibraryCounts>({
    total: 0,
    uncategorized: 0,
    starred: 0,
    unread: 0,
    reading: 0,
    done: 0,
    active_jobs: 0,
    vocab: 0,
  });
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [total, setTotal] = useState(0);
  const [lastRead, setLastRead] = useState<Paper | null>(null);
  const [searchVersion, setSearchVersion] = useState(0);
  const [pageError, setPageError] = useState('');
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const pageRequest = useRef(0);
  const metaRequest = useRef(0);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [editingPaper, setEditingPaper] = useState<Paper | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [droppedBatch, setDroppedBatch] = useState<DroppedBatch>();
  const [windowDrag, setWindowDrag] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [noteCardOpen, setNoteCardOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [uiZoom, setUiZoom] = useState<number>(() => {
    const raw = Number(localStorage.getItem('lede.uiZoom'));
    return Number.isFinite(raw) && raw >= 0.85 && raw <= 1.3 ? raw : 1;
  });
  const [zoomOsd, setZoomOsd] = useState('');
  const zoomOsdTimerRef = useRef<number | null>(null);
  const libRootRef = useRef<HTMLDivElement | null>(null);
  const [libGuideOpen, setLibGuideOpen] = useState(
    () => localStorage.getItem('lede.libGuideDismissed') !== 'true',
  );
  const [helpOpen, setHelpOpen] = useState(false);

  const applyUiZoom = useCallback(
    (next: number) => {
      const clamped = Math.max(0.85, Math.min(1.3, Number(next.toFixed(2))));
      setUiZoom(clamped);
      localStorage.setItem('lede.uiZoom', String(clamped));
      setZoomOsd(`${t.library.uiZoomLabel} ${Math.round(clamped * 100)}%`);
      if (zoomOsdTimerRef.current) window.clearTimeout(zoomOsdTimerRef.current);
      zoomOsdTimerRef.current = window.setTimeout(() => setZoomOsd(''), 1200);
    },
    [t.library.uiZoomLabel],
  );

  // Smooth Ctrl + mouse-wheel & Ctrl + +/-/0 zoom for the Library homepage
  useEffect(() => {
    if (!isActive) return;
    const el = libRootRef.current;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.05 : -0.05;
      setUiZoom((cur) => {
        const clamped = Math.max(0.85, Math.min(1.3, Number((cur + delta).toFixed(2))));
        if (clamped === cur) return cur;
        localStorage.setItem('lede.uiZoom', String(clamped));
        setZoomOsd(`${t.library.uiZoomLabel} ${Math.round(clamped * 100)}%`);
        if (zoomOsdTimerRef.current) window.clearTimeout(zoomOsdTimerRef.current);
        zoomOsdTimerRef.current = window.setTimeout(() => setZoomOsd(''), 1200);
        return clamped;
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
        if (typing) return;
        e.preventDefault();
        if (e.key === '0') applyUiZoom(1);
        else applyUiZoom(uiZoom + (e.key === '-' ? -0.05 : 0.05));
      } else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '?' || e.key === '？')) {
        e.preventDefault();
        setHelpOpen((v) => !v);
      }
    };
    el?.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      el?.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [applyUiZoom, isActive, t.library.uiZoomLabel, uiZoom]);

  useEffect(() => {
    return () => {
      if (zoomOsdTimerRef.current) window.clearTimeout(zoomOsdTimerRef.current);
    };
  }, []);

  const lastJobs = useRef(new Map<string, ParseJob>());
  const onReadyRef = useRef(onBackgroundPaperReady);
  onReadyRef.current = onBackgroundPaperReady;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const toggleRowExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2600);
  }, []);

  const loadPage = useCallback(async () => {
    const request = ++pageRequest.current;
    const effectiveStarred = filter.kind === 'starred' || statusOverlay === 'starred';
    const effectiveStatus =
      statusOverlay === 'unread' || statusOverlay === 'reading' || statusOverlay === 'done'
        ? statusOverlay
        : null;
    const params = {
      collection_id: filter.kind === 'collection' ? filter.id : null,
      uncategorized: filter.kind === 'uncategorized' ? true : undefined,
      tag: filter.kind === 'tag' ? filter.name : null,
      status: effectiveStatus,
      starred: effectiveStarred ? true : undefined,
      sort,
    };
    try {
      const result = await api.listPapers({ ...params, limit: PAGE_SIZE, offset: pageIndex * PAGE_SIZE });
      if (request !== pageRequest.current) return;
      setPageError('');
      setTotal(result.total);
      setLastRead(result.continue_reading);
      setCounts(result.counts);
      if (pageIndex > 0 && pageIndex * PAGE_SIZE >= result.total) {
        setPageIndex(Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1));
        return;
      }
      for (const paper of result.items) {
        const prev = lastJobs.current.get(paper.id);
        if (paper.parse_status === 'ready' && prev && prev.parse_status !== 'ready' && !isActiveRef.current) {
          onReadyRef.current?.(paper.id, paper.title);
        }
        if (isPending(paper)) lastJobs.current.set(paper.id, paper);
        else lastJobs.current.delete(paper.id);
      }
      if (!result.counts.active_jobs) lastJobs.current.clear();
      setPapers(result.items);
      setSearchVersion((v) => v + 1);
    } catch (err) {
      if (request === pageRequest.current) setPageError(String(err));
    } finally {
      if (request === pageRequest.current) setLoading(false);
    }
  }, [filter, statusOverlay, sort, pageIndex]);

  const loadSidebar = useCallback(async () => {
    const request = ++metaRequest.current;
    const [cRes, tRes] = await Promise.all([api.listCollections(), api.listTags()]);
    if (request !== metaRequest.current) return;
    setCollections(cRes.items);
    setTags(tRes.items);
  }, []);

  const loadAll = useCallback(async () => {
    await Promise.all([loadPage(), loadSidebar()]);
  }, [loadPage, loadSidebar]);

  useEffect(() => {
    let cancelled = false;
    // On return from a reader tab, the latest position and note may still be in flight.
    const sync = refreshSignal > 0
      ? Promise.all([flushReadingPositions(), flushNoteDrafts()])
      : Promise.resolve();
    void sync.then(() => { if (!cancelled) void loadPage(); });
    return () => { cancelled = true; pageRequest.current++; };
  }, [loadPage, refreshSignal]);

  useEffect(() => {
    loadSidebar().catch(() => {});
  }, [loadSidebar, refreshSignal]);

  useEffect(() => {
    resultsRef.current?.scrollTo({ top: 0 });
  }, [filter, sort, statusOverlay, pageIndex, query]);

  // One small status request at a time. Re-fetch only the current page at job boundaries.
  useEffect(() => {
    if (!counts.active_jobs) return;
    let cancelled = false;
    let timer: number;
    const poll = async () => {
      try {
        const jobs = await api.listJobs();
        if (cancelled) return;
        const next = new Map(jobs.items.map((job) => [job.id, job]));
        const previous = lastJobs.current;
        const finished = [...previous.values()].some((prev) => {
          const current = next.get(prev.id);
          return !current || (prev.parse_status !== 'ready' && current.parse_status === 'ready');
        });
        if (finished || !jobs.active_jobs || jobs.active_jobs !== counts.active_jobs) {
          await loadPage();
        } else {
          setPapers((prev) => applyJobs(prev, next));
          setSearchHits((prev) => prev?.map((hit) => {
            const job = next.get(hit.paper.id);
            return job ? { ...hit, paper: { ...hit.paper, ...job } } : hit;
          }) ?? null);
        }
        if (!cancelled) lastJobs.current = next;
      } catch {
        // Transient service restarts are retried on the next tick.
      } finally {
        if (!cancelled) timer = window.setTimeout(poll, 1000);
      }
    };
    timer = window.setTimeout(poll, 650);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [counts.active_jobs, loadPage]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchHits(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.search(trimmed, controller.signal);
        if (!controller.signal.aborted) setSearchHits(res.items);
      } catch (err) {
        if (!controller.signal.aborted) {
          setSearchHits([]);
          showToast(String(err));
        }
      }
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query, searchVersion, showToast]);

  const activeCollection = useMemo(
    () => (filter.kind === 'collection' ? collections.find((c) => c.id === filter.id) ?? null : null),
    [collections, filter],
  );

  // Close topic note panel when leaving collections or switching to a collection with no note.
  useEffect(() => {
    if (!activeCollection) setNoteCardOpen(false);
  }, [activeCollection]);

  const collectionBreadcrumbs = useMemo(() => {
    if (!activeCollection) return [];
    const byId = new Map(collections.map((c) => [c.id, c]));
    const chain: Collection[] = [];
    let cur: Collection | undefined = activeCollection;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      chain.unshift(cur);
      cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
    }
    return chain;
  }, [activeCollection, collections]);

  const handleLoadSample = async () => {
    if (loadingSample) return;
    setLoadingSample(true);
    try {
      const res = await api.loadSample();
      await loadAll();
      onOpenPaper(res.paper.id, { title: res.paper.title });
    } finally {
      setLoadingSample(false);
    }
  };

  const toggleStar = async (paper: Paper) => {
    const updated = await api.updatePaper(paper.id, { starred: !paper.starred });
    setPapers((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    loadAll().catch(() => {});
  };

  const cycleStatus = async (paper: Paper) => {
    const updated = await api.updatePaper(paper.id, { reading_status: NEXT_STATUS[paper.reading_status] });
    setPapers((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    loadAll().catch(() => {});
  };

  const changeJob = async (paper: Paper, action: 'retry' | 'cancel') => {
    try {
      const updated = await (action === 'retry' ? api.retryPaper(paper.id) : api.cancelPaper(paper.id));
      setPapers((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      await loadPage();
    } catch (err) {
      showToast(String(err));
    }
  };

  const handleImported = (count: number) => {
    showToast(count ? t.library.dropUploaded + ' (' + count + ')' : t.library.addedToCollection);
    if (count && pageIndex > 0) setPageIndex(0);
    else void loadPage();
    loadSidebar().catch(() => {});
  };

  const uploadDroppedFiles = async (files: File[], collectionId: string | null) => {
    setWindowDrag(false);
    try {
      // Drag-and-drop is always local. Network enrichment requires the explicit import controls.
      const result = await api.uploadPdfs(files, collectionId);
      if (result.items.length) handleImported(result.items.length);
      if (result.duplicates.length || result.errors.length) {
        setDroppedBatch({ files, collectionId, result });
        setImportOpen(true);
      }
    } catch (err) {
      showToast(String(err));
      setDroppedBatch({ files, collectionId });
      setImportOpen(true);
    }
  };

  const handleDropOnMain = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setWindowDrag(false);
    if (importOpen) return;
    // Ignore internal paper/collection drag events.
    if (
      e.dataTransfer.types.includes('application/x-lede-paper') ||
      e.dataTransfer.types.includes('application/x-lede-collection')
    ) {
      return;
    }
    const pdfs = Array.from(e.dataTransfer.files).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (pdfs.length === 0) return;
    const targetCol = filter.kind === 'collection' ? filter.id : null;
    await uploadDroppedFiles(pdfs, targetCol);
  };

  const handleDropPaperToCollection = async (paperId: string, collectionId: string) => {
    await api.addPaperToCollection(collectionId, paperId);
    const colName = collections.find((c) => c.id === collectionId)?.name ?? '';
    showToast(`${t.library.addedToCollection} ${colName}`);
    loadAll().catch(() => {});
  };

  const handleMoveCollection = async (collectionId: string, targetParentId: string | null) => {
    await api.updateCollection(
      collectionId,
      targetParentId === null ? { move_to_root: true } : { parent_id: targetParentId },
    );
    showToast(t.library.movedCollection);
    loadAll().catch(() => {});
  };

  const handleRemoveFromCollection = async (paper: Paper) => {
    if (filter.kind !== 'collection') return;
    await api.removePaperFromCollection(filter.id, paper.id);
    showToast(t.library.removedFromCollection);
    loadAll().catch(() => {});
  };

  const handleQuickDelete = async (paper: Paper) => {
    if (!window.confirm(t.library.deleteConfirm)) return;
    await api.deletePaper(paper.id);
    onPaperDeleted?.(paper.id);
    loadAll().catch(() => {});
  };

  const handleSaveCollectionNote = async (collectionId: string, noteMd: string) => {
    const updated = await api.updateCollection(collectionId, { note_md: noteMd });
    setCollections((prev) =>
      prev.map((c) =>
        c.id === collectionId
          ? { ...c, note_md: updated.note_md ?? noteMd, has_note: Boolean((updated.note_md ?? noteMd).trim()) }
          : c,
      ),
    );
  };

  const headingLabel = () => {
    if (query.trim()) return `“${query.trim()}”`;
    if (filter.kind === 'all') return t.nav.allPapers;
    if (filter.kind === 'uncategorized') return t.nav.uncategorized;
    if (filter.kind === 'starred') return t.nav.starred;
    if (filter.kind === 'tag') return `#${filter.name}`;
    return activeCollection?.name ?? t.nav.collections;
  };

  const displayRows: SearchHit[] = query.trim()
    ? searchHits ?? []
    : papers.map((paper) => ({ paper, snippet: '', match_field: '' }));
  const pageCount = Math.ceil(total / PAGE_SIZE);

  const statusPill = (st: ReadingStatus) => {
    if (st === 'reading') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          {t.library.statusReading}
        </span>
      );
    }
    if (st === 'done') {
      return (
        <span className="inline-flex items-center rounded-full bg-[var(--shell-hover)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)]">
          {t.library.statusDone}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--border)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-muted)]">
        {t.library.statusUnread}
      </span>
    );
  };

  const parseBadge = (paper: Paper) => {
    const ready = paper.parse_status === 'ready';
    const failed = paper.parse_status === 'failed';
    const cancelled = paper.parse_error_code === 'CANCELLED';
    const scan = paper.parse_error_code === 'SCANNED_PDF_UNSUPPORTED';
    const conflict = paper.parse_error_code === 'ANNOTATION_CONFLICT';
    if (ready && !paper.metadata_pending && !paper.parse_error_code) return null;
    const labelMap = {
      queued: t.library.parseQueued,
      downloading_model: t.library.parseDownloading,
      parsing: t.library.parseParsing + ' ' + paper.parse_progress + '%',
      extracting_meta: t.library.parseMeta,
      ready: zh ? '可以阅读 · 正在补全题录' : 'Ready · Fetching metadata',
      failed: t.library.parseFailed,
    };
    const reason = cancelled ? (zh ? '已取消' : 'Cancelled')
      : scan ? (zh ? '扫描件没有文字层，仍可阅读原 PDF' : 'No text layer. You can still read the PDF.')
      : conflict ? (zh ? '为保留已有批注，已沿用原排版' : 'Previous layout kept to protect annotations')
      : ready ? (zh ? '重新解析失败，已保留原排版' : 'Reparse failed. Previous layout kept.')
      : t.library.parseFailed + ' · ' + (paper.parse_error || 'Error');
    const pending = isPending(paper);
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11.5px]">
        {pending ? (
          <span className="inline-flex items-center gap-1 text-[var(--accent)]">
            <Loader2 className="h-3 w-3 animate-spin" />{labelMap[paper.parse_status]}
          </span>
        ) : (
          <span title={paper.parse_error} className={'inline-flex items-center gap-1 ' +
            (cancelled || ready || scan ? 'text-[var(--ink-muted)]' : 'text-[var(--danger)]')}>
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />{reason}
          </span>
        )}
        {!ready && paper.parse_error_code !== 'PDF_MISSING' && (
          <button type="button"
            onClick={(e) => { e.stopPropagation(); onOpenPaper(paper.id, { title: paper.title, openPdf: true }); }}
            className="inline-flex items-center gap-1 rounded border border-[var(--accent-ring)] bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent)]">
            <FileText className="h-3 w-3" />{zh ? '先读原 PDF' : 'Read PDF'}
          </button>
        )}
        {pending && (
          <button type="button" onClick={(e) => { e.stopPropagation(); void changeJob(paper, 'cancel'); }}
            className="rounded px-1.5 py-0.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]">
            {t.reader.cancel}
          </button>
        )}
        {failed && !scan && (
          <button type="button" onClick={(e) => { e.stopPropagation(); void changeJob(paper, 'retry'); }}
            className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-1.5 py-0.5">
            <RotateCw className="h-2.5 w-2.5" />{t.library.retry}
          </button>
        )}
      </div>
    );
  };

  const matchLabel = (field?: string) => {
    if (field === 'note') return t.library.matchNote;
    if (field === 'highlight') return t.library.childHighlights;
    if (field === 'one_liner') return t.library.matchTakeaway;
    return t.library.matchBody;
  };

  const editPaper = async (id: string) => {
    // The paginated list intentionally excludes full abstracts and notes.
    try { setEditingPaper(await api.getPaper(id)); } catch (err) { showToast(String(err)); }
  };

  const activeColorHex = collectionColorHex(activeCollection?.color);

  return (
    <div ref={libRootRef} className="lede-shell relative flex h-full overflow-hidden">
      <div
        style={{ zoom: uiZoom }}
        className="flex h-full min-h-0 w-full flex-1 overflow-hidden"
        onDragOver={(e) => {
          if (importOpen) return;
          if (
            e.dataTransfer.types.includes('Files') &&
            !e.dataTransfer.types.includes('application/x-lede-paper') &&
            !e.dataTransfer.types.includes('application/x-lede-collection')
          ) {
            e.preventDefault();
            setWindowDrag(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setWindowDrag(false);
        }}
        onDrop={handleDropOnMain}
      >
      <LibrarySidebar
        width={sidebarWidth}
        filter={filter}
        onFilterChange={(next) => {
          setQuery('');
          setPageIndex(0);
          setFilter(next);
          if (next.kind === 'starred' && statusOverlay === 'starred') {
            setStatusOverlay('all');
          }
        }}
        counts={counts}
        collections={collections}
        tags={tags}
        onRefresh={() => loadAll().catch(() => {})}
        onDropPaperToCollection={handleDropPaperToCollection}
        onDropFilesToCollection={(files, colId) => uploadDroppedFiles(files, colId)}
        onMoveCollection={handleMoveCollection}
        onOpenVocab={() => onOpenVocab()}
        onOpenSettings={() => onOpenSettings(false)}
        vocabCount={counts.vocab}
        updateInfo={updateInfo}
        onDismissUpdate={onDismissUpdate}
        theme={theme}
        onThemeChange={onThemeChange}
        uiZoom={uiZoom}
        onUiZoomChange={applyUiZoom}
      />
      <ResizableHandle
        side="left"
        width={sidebarWidth}
        min={196}
        max={340}
        defaultWidth={246}
        scale={uiZoom}
        onChange={setSidebarWidth}
        onCommit={(w) => localStorage.setItem('lede.libSidebarW', String(w))}
      />

      {/* Primary gallery surface */}
      <main className="relative flex min-w-0 flex-1 flex-col bg-[var(--surface)]">
        <header className="border-b border-[var(--border)] bg-[var(--surface)]/95 px-7 py-3.5 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              {collectionBreadcrumbs.length > 1 && !query.trim() && (
                <div className="mb-1 flex flex-wrap items-center gap-1 text-[11.5px] text-[var(--ink-faint)]">
                  {collectionBreadcrumbs.slice(0, -1).map((bc) => (
                    <Fragment key={bc.id}>
                      <button
                        type="button"
                        onClick={() => { setPageIndex(0); setFilter({ kind: 'collection', id: bc.id }); }}
                        className="hover:text-[var(--ink)] hover:underline"
                      >
                        {bc.name}
                      </button>
                      <span>/</span>
                    </Fragment>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2.5">
                {activeColorHex && !query.trim() && (
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: activeColorHex }}
                  />
                )}
                <h1
                  className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]"
                  style={{ fontFamily: 'var(--font-reading-serif)' }}
                >
                  {headingLabel()}
                </h1>
                <span className="text-[12.5px] tabular-nums text-[var(--ink-faint)]">{query.trim() ? displayRows.length : total}</span>
                {activeCollection && !query.trim() && (
                  <button
                    type="button"
                    onClick={() => setNoteCardOpen((v) => !v)}
                    className={`ml-1 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      noteCardOpen
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <BookText className="h-3.5 w-3.5" />
                    <span>{t.library.collectionNote}</span>
                    {activeCollection.has_note && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <div className="relative w-60 sm:w-72">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-faint)]" />
                <input
                  type="search"
                  value={query}
                  maxLength={200}
                  onChange={(e) => { setSearchHits(null); setQuery(e.target.value); }}
                  placeholder={zh ? '搜论文、笔记、高亮或批注…' : 'Search papers, notes or highlights…'}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] py-1.5 pr-8 pl-8.5 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:bg-[var(--elevated)] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                    className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <select
                value={sort}
                disabled={Boolean(query.trim())}
                onChange={(e) => { setPageIndex(0); setSort(e.target.value); }}
                aria-label="Sort papers"
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <option value="created_desc">{t.library.sortNewest}</option>
                <option value="updated_desc">{t.library.sortUpdated}</option>
                <option value="year_desc">{t.library.sortYearDesc}</option>
                <option value="year_asc">{t.library.sortYearAsc}</option>
                <option value="title_asc">{t.library.sortTitle}</option>
                <option value="venue_asc">{t.library.sortVenue}</option>
              </select>

              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                title={t.library.helpBtn}
                aria-label={t.library.helpBtn}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--elevated)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
              >
                <HelpCircle className="h-4 w-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setDroppedBatch(undefined);
                  setImportOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--accent-contrast)] shadow-[var(--shadow-sm)] transition-colors hover:bg-[var(--accent-hover)]"
              >
                <Plus className="h-4 w-4" />
                {t.library.importPdf}
              </button>
            </div>
          </div>

          {/* Composable reading-status filter pills (stack cleanly with collections/tags) */}
          {!query.trim() && counts.total > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['all', t.library.filterAll],
                  ['unread', t.nav.unread],
                  ['reading', t.nav.reading],
                  ['done', t.nav.done],
                  ...(filter.kind !== 'starred' ? ([['starred', t.nav.starred]] as const) : []),
                ] as const
              ).map(([id, label]) => {
                const active = statusOverlay === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => { setPageIndex(0); setStatusOverlay(id); }}
                    className={`rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)] ring-1 ring-[var(--accent-ring)]'
                        : 'text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </header>

        <div ref={resultsRef} className="lede-scroll flex-1 overflow-y-auto px-7 py-5">
          {lastRead && filter.kind === 'all' && statusOverlay === 'all' && !query.trim() && !pageIndex && (
            <button type="button"
              onClick={() => onOpenPaper(lastRead.id, { title: lastRead.title, blockId: lastRead.last_block_id || null })}
              className="mb-4 flex w-full items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-left transition-colors hover:border-[var(--accent-ring)] hover:bg-[var(--accent-soft)]">
              <BookOpen className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              <span className="shrink-0 text-[12.5px] font-medium text-[var(--accent)]">{zh ? '继续阅读' : 'Continue reading'}</span>
              <span className="flex-1 truncate text-[14.5px] font-medium" style={{ fontFamily: 'var(--font-reading-serif)' }}>{lastRead.title}</span>
              <span className="text-[12px] tabular-nums text-[var(--ink-muted)]">{Math.round(lastRead.scroll_ratio * 100)}%</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            </button>
          )}
          {libGuideOpen && !query.trim() && !pageIndex && counts.total > 0 && (
            <div className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--elevated)] p-3.5 shadow-[var(--shadow-sm)]">
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                {[
                  ['1', t.library.guideStep1Title, t.library.guideStep1Desc],
                  ['2', t.library.guideStep2Title, t.library.guideStep2Desc],
                  ['3', t.library.guideStep3Title, t.library.guideStep3Desc],
                ].map(([num, title, desc]) => (
                  <div
                    key={num}
                    className="flex items-start gap-2.5 rounded-lg bg-[var(--surface)] px-3 py-2.5"
                  >
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[11px] font-semibold tabular-nums text-[var(--accent)]">
                      {num}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--ink)]">{title}</div>
                      <div className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--ink-muted)]">{desc}</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setLibGuideOpen(false);
                    localStorage.setItem('lede.libGuideDismissed', 'true');
                  }}
                  className="rounded-md px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  {t.library.guideDismiss}
                </button>
              </div>
            </div>
          )}

          {showLlmGuide && !libGuideOpen && counts.total > 0 && !query.trim() && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[12.5px] text-[var(--ink-secondary)]">
              <span>{t.library.llmGuideText}</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenSettings(true)}
                  className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]"
                >
                  {t.library.llmGuideBtn}
                </button>
                {onDismissLlmGuide && (
                  <button
                    type="button"
                    onClick={onDismissLlmGuide}
                    aria-label="Dismiss"
                    className="rounded p-0.5 text-[var(--ink-faint)] hover:text-[var(--ink)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {activeCollection && noteCardOpen && !query.trim() && (
            <CollectionNoteCard
              collectionId={activeCollection.id}
              collectionName={activeCollection.name}
              initialNote={activeCollection.note_md ?? ''}
              onSaveNote={handleSaveCollectionNote}
              onClose={() => setNoteCardOpen(false)}
            />
          )}

          {pageError ? (
            <div className="py-10 text-center text-[13px] text-[var(--danger)]" role="alert">
              {pageError}
              <button className="ml-3 underline" onClick={() => void loadPage()}>{t.library.retry}</button>
            </div>
          ) : loading || (query.trim() && !searchHits) ? (
            <div className="flex h-52 items-center justify-center text-[var(--ink-faint)]">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : counts.total === 0 ? (
            <div className="mx-auto flex max-w-lg flex-col items-center justify-center py-20 text-center">
              <div
                className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--elevated)] text-[26px] font-bold text-[var(--accent)] shadow-[var(--shadow-sm)]"
                style={{ fontFamily: 'var(--font-reading-serif)' }}
              >
                L
              </div>
              <h2
                className="text-[26px] leading-snug font-semibold tracking-[-0.02em] text-[var(--ink)]"
                style={{ fontFamily: 'var(--font-reading-serif)' }}
              >
                {t.library.emptyTitle}
              </h2>
              <p className="mt-3 text-[14px] leading-relaxed text-[var(--ink-muted)]">
                {t.library.emptyDesc}
              </p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setDroppedBatch(undefined);
                    setImportOpen(true);
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--accent-contrast)] transition-colors hover:bg-[var(--accent-hover)]"
                >
                  <Plus className="h-4 w-4" />
                  {t.library.importPdf}
                </button>
                <button
                  type="button"
                  disabled={loadingSample}
                  onClick={handleLoadSample}
                  className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] px-5 py-2.5 text-[13.5px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-subtle)]"
                >
                  {loadingSample ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                  )}
                  {loadingSample ? t.library.loadingSample : t.library.trySample}
                </button>
              </div>
              <p className="mt-6 text-[12px] text-[var(--ink-faint)]">
                {modelStatus?.state === 'ready' ? t.library.modelHintReady : t.library.modelHintMissing}
              </p>
            </div>
          ) : displayRows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <BookOpen className="mb-3 h-8 w-8 text-[var(--ink-faint)]" />
              <p className="text-[14px] text-[var(--ink-muted)]">{t.library.noMatches}</p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setStatusOverlay('all');
                  setPageIndex(0);
                  setFilter({ kind: 'all' });
                }}
                className="mt-3 rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                {t.library.clearFilter}
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[11.5px] font-medium tracking-[0.04em] uppercase text-[var(--ink-faint)]">
                    <th className="w-13 py-2.5 pr-1" />
                    <th className="py-2.5 pr-5">{t.library.colTitle}</th>
                    <th className="w-40 py-2.5 pr-3">{t.library.colFirstAuthor}</th>
                    <th className="w-28 py-2.5 pr-3">{t.library.colVenue}</th>
                    <th className="w-16 py-2.5 pr-3">{t.library.colYear}</th>
                    <th className="w-24 py-2.5 pr-2">{t.library.colStatus}</th>
                    <th className="w-24 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {displayRows.map((hit) => {
                    const { paper, snippet, match_field: matchField } = hit;
                    const isReady = paper.parse_status === 'ready';
                    const open = () => {
                      if (paper.parse_error_code === 'PDF_MISSING') return;
                      onOpenPaper(paper.id, { title: paper.title, ...searchTarget(hit), openPdf: !isReady });
                    };
                    const isExpanded = expandedIds.has(paper.id);
                    const hasNote = paper.has_note ?? Boolean(paper.note_md?.trim());
                    const noteExcerpt =
                      paper.note_excerpt ||
                      (paper.note_md || '')
                        .split('\n')
                        .map((ln) =>
                          ln.replace(/^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/, '').replace(/[*_`~]+/g, '').trim(),
                        )
                        .find((ln) => ln && ln !== '---') ||
                      '';
                    const hlCount = paper.highlight_count ?? 0;
                    const vbCount = paper.vocab_count ?? 0;
                    const hasExtras = hasNote || hlCount > 0 || vbCount > 0;
                    const inActiveCollection =
                      filter.kind === 'collection' && paper.collection_ids.includes(filter.id);

                    return (
                      <Fragment key={paper.id}>
                        <tr
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('application/x-lede-paper', paper.id);
                            e.dataTransfer.effectAllowed = 'copyMove';
                          }}
                          onClick={open}
                          className={`group transition-colors ${
                            paper.parse_error_code !== 'PDF_MISSING' ? 'cursor-pointer hover:bg-[var(--surface-subtle)]' : 'opacity-90'
                          } ${isExpanded ? 'bg-[var(--surface-subtle)]/40' : ''}`}
                        >
                          <td className="py-3.5 pr-1 align-top">
                            <div className="mt-0.5 flex items-center gap-0.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleRowExpand(paper.id);
                                }}
                                aria-expanded={isExpanded}
                                aria-label={isExpanded ? t.library.collapseRow : t.library.expandRow}
                                title={isExpanded ? t.library.collapseRow : t.library.expandRow}
                                className="flex h-5 w-5 items-center justify-center rounded text-[var(--ink-faint)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                              >
                                <ChevronRight
                                  className={`h-3.5 w-3.5 transition-transform duration-150 ${
                                    isExpanded ? 'rotate-90 text-[var(--ink-secondary)]' : ''
                                  }`}
                                />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleStar(paper);
                                }}
                                aria-label="Toggle star"
                                className={`rounded p-0.5 transition-colors ${
                                  paper.starred
                                    ? 'text-[#c7911d]'
                                    : 'text-[var(--ink-faint)] opacity-40 hover:opacity-100 group-hover:opacity-80'
                                }`}
                              >
                                <Star className="h-3.5 w-3.5" fill={paper.starred ? 'currentColor' : 'none'} />
                              </button>
                            </div>
                          </td>
                          <td className="py-3.5 pr-5 align-top">
                            <div className="flex items-start gap-2">
                              <button type="button"
                                disabled={paper.parse_error_code === 'PDF_MISSING'}
                                className="text-left text-[15px] leading-snug font-medium text-[var(--ink)] group-hover:text-[var(--accent)]"
                                style={{ fontFamily: 'var(--font-reading-serif)' }}
                              >
                                {paper.title}
                              </button>
                              {paper.arxiv_id && /v\d+$/i.test(paper.arxiv_id) && (
                                <span className="shrink-0 text-[11px] text-[var(--ink-muted)]" title={'arXiv ' + paper.arxiv_id}>
                                  {paper.arxiv_id.match(/v\d+$/i)?.[0]}
                                </span>
                              )}
                            </div>
                            {paper.one_liner && (
                              <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
                                {paper.one_liner}
                              </p>
                            )}
                            {snippet && (
                              <p className="mt-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)]">
                                <span className="mr-1.5 font-medium text-[var(--accent)]">{matchLabel(matchField)}</span>
                                {renderSnippet(snippet, query.trim())}
                              </p>
                            )}
                            {(paper.tags.length > 0 || (hasExtras && !isExpanded)) && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                {paper.tags.map((tg) => (
                                  <span
                                    key={tg}
                                    className="rounded bg-[var(--shell)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]"
                                  >
                                    #{tg}
                                  </span>
                                ))}
                                {hasExtras && !isExpanded && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleRowExpand(paper.id);
                                    }}
                                    title={t.library.expandRow}
                                    className="inline-flex items-center gap-2 rounded px-1 py-0.5 text-[11px] text-[var(--ink-faint)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink-secondary)]"
                                  >
                                    {hasNote && (
                                      <span className="inline-flex items-center gap-0.5">
                                        <StickyNote className="h-3 w-3" />
                                        {t.library.childNote}
                                      </span>
                                    )}
                                    {hlCount > 0 && (
                                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                                        <Highlighter className="h-3 w-3" />
                                        {hlCount}
                                      </span>
                                    )}
                                    {vbCount > 0 && (
                                      <span className="inline-flex items-center gap-0.5 tabular-nums">
                                        <BookMarked className="h-3 w-3" />
                                        {vbCount}
                                      </span>
                                    )}
                                  </button>
                                )}
                              </div>
                            )}
                            {parseBadge(paper)}
                          </td>
                          <td className="py-3.5 pr-3 align-top text-[13px] text-[var(--ink-secondary)]">
                            {paper.first_author || <span className="text-[var(--ink-faint)]">—</span>}
                          </td>
                          <td className="py-3.5 pr-3 align-top">
                            {paper.venue_short ? (
                              <span
                                title={paper.venue}
                                className="inline-block max-w-[112px] truncate rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)]"
                              >
                                {paper.venue_short}
                              </span>
                            ) : (
                              <span className="text-[13px] text-[var(--ink-faint)]">—</span>
                            )}
                          </td>
                          <td className="py-3.5 pr-3 align-top text-[13px] tabular-nums text-[var(--ink-muted)]">
                            {paper.year ?? '—'}
                          </td>
                          <td className="py-3.5 pr-2 align-top">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                cycleStatus(paper);
                              }}
                              className="transition-opacity hover:opacity-80"
                            >
                              {statusPill(paper.reading_status)}
                            </button>
                          </td>
                          <td className="py-3.5 align-top text-right">
                            <div className="inline-flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                              <button
                                type="button"
                                title={t.library.editMeta}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void editPaper(paper.id);
                                }}
                                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5" />
                              </button>
                              {inActiveCollection && (
                                <button
                                  type="button"
                                  title={t.library.removeFromCollection}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRemoveFromCollection(paper);
                                  }}
                                  className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                                >
                                  <FolderMinus className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                title={t.nav.delete}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleQuickDelete(paper);
                                }}
                                className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="border-t-0 bg-[var(--surface-subtle)]/55">
                            <td />
                            <td colSpan={6} className="pt-0.5 pr-4 pb-3">
                              <div className="ml-1 space-y-0.5 border-l border-[var(--border-strong)] pl-3.5">
                                <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[12.5px] transition-colors hover:bg-[var(--shell-hover)]">
                                  <button
                                    type="button"
                                    disabled={paper.parse_error_code === 'PDF_MISSING'}
                                    onClick={open}
                                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-[var(--ink)] disabled:cursor-default disabled:opacity-60"
                                  >
                                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                    <span className="shrink-0 font-medium">{isReady ? t.library.childPdf : (zh ? '原 PDF' : 'Original PDF')}</span>
                                    {paper.pdf_filename && (
                                      <span className="truncate text-[12px] text-[var(--ink-faint)]">
                                        {paper.pdf_filename}
                                      </span>
                                    )}
                                    {paper.page_count > 0 && (
                                      <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--ink-faint)]">
                                        · {paper.page_count}p
                                      </span>
                                    )}
                                  </button>
                                  {isReady && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenPaper(paper.id, { openPdf: true, title: paper.title })}
                                      className="inline-flex shrink-0 items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
                                    >
                                      <Columns2 className="h-3 w-3" />
                                      {t.library.childOriginalPdf}
                                    </button>
                                  )}
                                </div>

                                {hasNote && (
                                  <button
                                    type="button"
                                    disabled={!isReady}
                                    onClick={() => isReady && onOpenPaper(paper.id, { panel: 'note', title: paper.title })}
                                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)] disabled:cursor-default disabled:opacity-60"
                                  >
                                    <StickyNote className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                                    <span className="shrink-0 font-medium text-[var(--ink)]">{t.library.childNote}</span>
                                    {noteExcerpt && (
                                      <span className="truncate text-[12px] text-[var(--ink-muted)]">{noteExcerpt}</span>
                                    )}
                                  </button>
                                )}

                                {hlCount > 0 && (
                                  <button
                                    type="button"
                                    disabled={!isReady}
                                    onClick={() =>
                                      isReady && onOpenPaper(paper.id, { panel: 'highlights', title: paper.title })
                                    }
                                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)] disabled:cursor-default disabled:opacity-60"
                                  >
                                    <Highlighter className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                                    <span className="font-medium text-[var(--ink)]">{t.library.childHighlights}</span>
                                    <span className="text-[11.5px] tabular-nums text-[var(--ink-faint)]">{hlCount}</span>
                                  </button>
                                )}

                                {vbCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenVocab(paper.id)}
                                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                                  >
                                    <BookMarked className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                                    <span className="font-medium text-[var(--ink)]">{t.library.childVocab}</span>
                                    <span className="text-[11.5px] tabular-nums text-[var(--ink-faint)]">{vbCount}</span>
                                  </button>
                                )}

                                {!hasExtras && (
                                  <p className="px-2 py-1 text-[11.5px] text-[var(--ink-faint)]">
                                    {t.library.childEmptyHint}
                                  </p>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {pageCount > 1 && !query.trim() && (
          <nav aria-label={zh ? '论文分页' : 'Paper pages'}
            className="flex shrink-0 items-center justify-end gap-3 border-t border-[var(--border)] bg-[var(--surface)] px-7 py-2.5 text-[12.5px]">
            <span className="mr-auto tabular-nums text-[var(--ink-muted)]">
              {pageIndex * PAGE_SIZE + 1}–{Math.min(total, (pageIndex + 1) * PAGE_SIZE)} / {total}
            </span>
            <button type="button" disabled={!pageIndex} onClick={() => setPageIndex(pageIndex - 1)}
              className="rounded-md border border-[var(--border)] px-2 py-1 hover:bg-[var(--shell-hover)] disabled:opacity-40">
              {zh ? '上一页' : 'Previous'}
            </button>
            <span aria-live="polite" className="tabular-nums">{pageIndex + 1} / {pageCount}</span>
            <button type="button" disabled={pageIndex + 1 >= pageCount} onClick={() => setPageIndex(pageIndex + 1)}
              className="rounded-md border border-[var(--border)] px-2 py-1 hover:bg-[var(--shell-hover)] disabled:opacity-40">
              {zh ? '下一页' : 'Next'}
            </button>
          </nav>
        )}

        {windowDrag && (
          <div className="pointer-events-none absolute inset-4 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[color-mix(in_srgb,var(--surface)_90%,transparent)] backdrop-blur-xs">
            <p className="text-[16px] font-medium text-[var(--accent)]">{t.importModal.dropTitle}</p>
          </div>
        )}

        {toast && (
          <div className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2 rounded-full bg-[var(--accent)] px-4 py-2 text-[12.5px] font-medium text-[var(--accent-contrast)] shadow-[var(--shadow-popover)]">
            {toast}
          </div>
        )}
      </main>

      <PaperMetaDrawer
        paper={editingPaper}
        collections={collections}
        onClose={() => setEditingPaper(null)}
        onUpdated={(updated) => {
          setEditingPaper((current) => current?.id === updated.id ? updated : current);
          loadAll().catch(() => {});
        }}
        onDeleted={() => {
          if (editingPaper) onPaperDeleted?.(editingPaper.id);
          loadAll().catch(() => {});
        }}
      />

      {importOpen && (
        <ImportModal
          onClose={() => { setImportOpen(false); setDroppedBatch(undefined); }}
          collections={collections}
          defaultCollectionId={filter.kind === 'collection' ? filter.id : null}
          modelStatus={modelStatus}
          droppedBatch={droppedBatch}
          onImported={handleImported}
          onOpenPaper={(pid, title, openPdf) => onOpenPaper(pid, { title, openPdf })}
        />
      )}
      </div>

      {zoomOsd && (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--elevated)]/95 px-3.5 py-1.5 text-[12px] font-medium tabular-nums text-[var(--ink)] shadow-[var(--shadow-popover)] backdrop-blur-sm">
          <span>{zoomOsd}</span>
          <span className="text-[11px] font-normal text-[var(--ink-faint)]">· {t.reader.zoomOsdReset}</span>
        </div>
      )}

      <ShortcutsModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        defaultTab="guide"
        onRestoreGuide={() => {
          localStorage.removeItem('lede.libGuideDismissed');
          localStorage.removeItem('lede.readerGuideDismissed');
          setLibGuideOpen(true);
        }}
      />
    </div>
  );
}
