import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  BookText,
  ChevronRight,
  Copy,
  FileText,
  FolderMinus,
  HelpCircle,
  LayoutList,
  Loader2,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  Collection,
  ParseJob,
  LibraryCounts,
  LibraryFacets,
  ModelStatus,
  Paper,
  PaperCard,
  PaperRole,
  ReadingStatus,
  SearchHit,
  StarLevel,
  TagItem,
  ThemeId,
} from '../api/types';
import { LibraryUpdateBanner } from '../components/updates/UpdateNotices';
import { CollectionNoteCard } from '../components/library/CollectionNoteCard';
import { ComparisonMatrix } from '../components/library/ComparisonMatrix';
import { InlinePaperTags } from '../components/library/InlinePaperTags';
import { collectionColorHex } from '../components/library/collectionColors';
import { LibrarySidebar, type LibraryFilter } from '../components/library/LibrarySidebar';
import { PaperStars, StarFilter } from '../components/library/PaperStars';
import { PaperResources } from '../components/library/PaperResources';
import { PaperMetaDrawer } from '../components/library/PaperMetaDrawer';
import {
  DEFAULT_MATRIX_COLUMNS,
  sanitizeMatrixColumns,
  type MatrixColumnId,
} from '../components/knowledge/matrixExport';
import { PAPER_ROLE_META, PAPER_ROLE_ORDER, paperRoleLabel } from '../components/knowledge/researchCardMeta';
import { DEFAULT_METADATA_OPTIONS } from '../components/library/MetadataChoices';
import { ImportModal } from '../components/modals/ImportModal';
import { flushNoteDrafts } from '../components/notes/useNoteDraft';
import { flushReadingPositions } from '../components/reader/readingPosition';
import { applyJobs, isPending, searchTarget, type DroppedBatch } from '../components/library/libraryState';
import { ResizableHandle } from '../components/ui/ResizableHandle';
import { ShortcutsModal } from '../components/ui/ShortcutsModal';
import { useI18n } from '../i18n';
import '../styles/libraryGuide.css';
import '../styles/paperResources.css';

export interface OpenPaperOptions {
  vocabId?: string;
  panel?: 'card' | 'note' | 'highlights';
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
  const [starLevel, setStarLevel] = useState<StarLevel>(0);
  const [venueFilter, setVenueFilter] = useState<string>('');
  const [yearFilter, setYearFilter] = useState<number | null>(null);
  const [roleFilter, setRoleFilter] = useState<PaperRole>('');
  const [facets, setFacets] = useState<LibraryFacets>({ venues: [], years: [], roles: [], missing_metadata: 0 });
  const [metadataDefaults, setMetadataDefaults] = useState(DEFAULT_METADATA_OPTIONS);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'matrix'>(() =>
    localStorage.getItem('lede.libViewMode') === 'matrix' ? 'matrix' : 'list',
  );
  const [globalMatrixCols, setGlobalMatrixCols] = useState<MatrixColumnId[]>(() => {
    try {
      const raw = localStorage.getItem('lede.matrixCols');
      return raw ? sanitizeMatrixColumns(JSON.parse(raw)) : [...DEFAULT_MATRIX_COLUMNS];
    } catch {
      return [...DEFAULT_MATRIX_COLUMNS];
    }
  });
  const showStarFilter = filter.kind === 'starred' || statusOverlay === 'starred';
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
  const [guideDismissed, setGuideDismissed] = useState(
    () => localStorage.getItem('lede.libGuideDismissed'),
  );
  const libGuideOpen = guideDismissed === null
    ? !lastRead && !counts.reading && !counts.done
    : guideDismissed === 'false';
  const setLibGuideOpen = (open: boolean) => {
    setGuideDismissed(String(!open));
    localStorage.setItem('lede.libGuideDismissed', String(!open));
  };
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
    const effectiveStatus =
      statusOverlay === 'unread' || statusOverlay === 'reading' || statusOverlay === 'done'
        ? statusOverlay
        : null;
    const params = {
      collection_id: filter.kind === 'collection' ? filter.id : null,
      uncategorized: filter.kind === 'uncategorized' ? true : undefined,
      tag: filter.kind === 'tag' ? filter.name : null,
      status: effectiveStatus,
      starred: showStarFilter || undefined,
      star_level: showStarFilter ? starLevel : undefined,
      venue_short: venueFilter || null,
      year: yearFilter,
      role: roleFilter || null,
      include_card_evidence: viewMode === 'matrix',
      sort,
    };
    try {
      const result = await api.listPapers({ ...params, limit: PAGE_SIZE, offset: pageIndex * PAGE_SIZE });
      if (request !== pageRequest.current) return;
      setPageError('');
      setTotal(result.total);
      setLastRead(result.continue_reading);
      setCounts(result.counts);
      if (result.facets) setFacets(result.facets);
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
  }, [filter, statusOverlay, showStarFilter, starLevel, venueFilter, yearFilter, roleFilter, viewMode, sort, pageIndex]);
  const currentPageLoader = useRef(loadPage);
  currentPageLoader.current = loadPage;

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
    api.getSettings().then((s) => {
      if (s.metadata) {
        setMetadataDefaults({
          online_metadata: s.metadata.auto_online_metadata,
          llm_metadata: s.metadata.auto_llm_metadata,
        });
      }
    }).catch(() => {});
  }, [loadSidebar, refreshSignal]);

  useEffect(() => {
    resultsRef.current?.scrollTo({ top: 0 });
    setSelectedIds(new Set());
  }, [filter, sort, statusOverlay, starLevel, venueFilter, yearFilter, roleFilter, pageIndex, query, viewMode]);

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

  // Close topic note panel when leaving collections and sync collection's default matrix view.
  useEffect(() => {
    if (!activeCollection) {
      setNoteCardOpen(false);
    } else if (activeCollection.matrix_config?.default_view) {
      setViewMode(activeCollection.matrix_config.default_view);
    }
  }, [activeCollection?.id]);

  const activeMatrixColumns = useMemo<MatrixColumnId[]>(() => {
    if (activeCollection?.matrix_config?.columns?.length) {
      return sanitizeMatrixColumns(activeCollection.matrix_config.columns);
    }
    return globalMatrixCols;
  }, [activeCollection, globalMatrixCols]);

  const handleChangeViewMode = (next: 'list' | 'matrix') => {
    setViewMode(next);
    localStorage.setItem('lede.libViewMode', next);
    if (activeCollection) {
      const colId = activeCollection.id;
      const nextCfg = { ...(activeCollection.matrix_config ?? {}), default_view: next };
      setCollections((prev) => prev.map((c) => (c.id === colId ? { ...c, matrix_config: nextCfg } : c)));
      void api.updateCollection(colId, { matrix_config: nextCfg }).catch(() => {});
    }
  };

  const handleMatrixColumnsChange = (cols: MatrixColumnId[]) => {
    if (activeCollection) {
      const colId = activeCollection.id;
      const nextCfg = { ...(activeCollection.matrix_config ?? {}), columns: cols };
      setCollections((prev) => prev.map((c) => (c.id === colId ? { ...c, matrix_config: nextCfg } : c)));
      void api.updateCollection(colId, { matrix_config: nextCfg }).catch(() => {});
    } else {
      setGlobalMatrixCols(cols);
      localStorage.setItem('lede.matrixCols', JSON.stringify(cols));
    }
  };

  const handleSaveMatrixCell = async (
    paperId: string,
    patch: { one_liner?: string; reading_status?: ReadingStatus; card?: Partial<PaperCard>; tags?: string[] },
  ) => {
    const updated = await api.updatePaper(paperId, patch);
    setPapers((prev) =>
      prev.map((p) => (p.id === paperId ? { ...updated, card_evidence: p.card_evidence } : p)),
    );
    setSearchHits((prev) =>
      prev?.map((hit) =>
        hit.paper.id === paperId
          ? { ...hit, paper: { ...updated, card_evidence: hit.paper.card_evidence } }
          : hit,
      ) ?? null,
    );
    if (patch.tags !== undefined) {
      loadSidebar().catch(() => {});
    }
  };

  const allTagNames = useMemo(() => tags.map((tg) => tg.name), [tags]);

  const handleWriteMatrixToCollectionNote = async (markdown: string) => {
    if (!activeCollection) return;
    const existing = (activeCollection.note_md ?? '').trim();
    const nextNote = existing ? `${existing}\n\n${markdown.trim()}` : markdown.trim();
    await handleSaveCollectionNote(activeCollection.id, nextNote);
    setNoteCardOpen(true);
    showToast(zh ? '已将对比矩阵写入专栏笔记' : 'Matrix appended to collection note');
  };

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
    } catch {
      showToast(t.library.sampleUnavailable);
    } finally {
      setLoadingSample(false);
    }
  };

  const setPaperStars = async (paper: Paper, level: StarLevel) => {
    try {
      const updated = await api.updatePaper(paper.id, { star_level: level });
      setPapers(prev => prev.map(p => p.id === updated.id ? updated : p));
      setSearchHits(prev => prev?.map(hit => hit.paper.id === updated.id ? { ...hit, paper: updated } : hit) ?? null);
      // Reload the current filters and pagination, even if the user switched collections during the save.
      await currentPageLoader.current();
    } catch (err) {
      showToast(String(err));
    }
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
      const result = await api.uploadPdfs(files, collectionId, false, metadataDefaults);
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

  const toggleSelectPaper = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    const ids = displayRows.map((h) => h.paper.id);
    if (ids.length > 0 && ids.every((id) => selectedIds.has(id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(ids));
    }
  };

  const handleBatchRefreshMissing = async (ids?: string[]) => {
    if (batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await api.batchRefreshMetadata(
        ids && ids.length > 0
          ? { paper_ids: ids, online_metadata: metadataDefaults.online_metadata, llm_metadata: metadataDefaults.llm_metadata }
          : { missing_only: true, online_metadata: metadataDefaults.online_metadata, llm_metadata: metadataDefaults.llm_metadata },
      );
      const n = res.queued || res.paper_ids.length;
      showToast(
        n > 0
          ? (zh ? `已开始补全 ${n} 篇论文题录` : `Refreshing metadata for ${n} papers`)
          : (zh ? '没有需要补全题录的论文' : 'No papers need metadata refresh'),
      );
      if (ids?.length) setSelectedIds(new Set());
      await loadPage();
    } catch (err) {
      showToast(String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchApply = async (patch: {
    reading_status?: ReadingStatus;
    role?: PaperRole;
    add_collection_id?: string;
  }) => {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await api.batchUpdatePapers({ paper_ids: ids, ...patch });
      showToast(zh ? `已更新 ${res.updated} 篇论文` : `Updated ${res.updated} papers`);
      setSelectedIds(new Set());
      await loadAll();
    } catch (err) {
      showToast(String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchCopyBibtex = async () => {
    const ids = Array.from(selectedIds);
    if (!ids.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await api.exportBibtex(ids);
      await navigator.clipboard.writeText(res.bibtex);
      showToast(zh ? `已复制 ${res.count} 条 BibTeX 引用` : `Copied ${res.count} BibTeX entries`);
    } catch (err) {
      showToast(String(err));
    } finally {
      setBatchBusy(false);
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
  const libraryTip = papers.some((paper) => paper.parse_status !== 'ready' && isPending(paper))
    ? t.library.guidePreview
    : collections.length && papers.some((paper) => expandedIds.has(paper.id))
      ? t.library.guideOrganize
      : t.library.guideExpand;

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
      : scan ? t.library.scannedError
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
          setStarLevel(0);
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
      <main className="lede-library-main relative flex min-w-0 flex-1 flex-col bg-[var(--surface)]">
        <header className="border-b border-[var(--border)] bg-[var(--surface)]/95 px-6 py-3 backdrop-blur-sm">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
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
                {counts.total > 0 && (
                  <span className="text-[12.5px] tabular-nums text-[var(--ink-faint)]">{query.trim() ? displayRows.length : total}</span>
                )}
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
                {counts.total > 0 && !query.trim() && (
                  <div
                    role="group"
                    aria-label={zh ? '书库视图' : 'Library view'}
                    className="ml-1 inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5 text-[12px]"
                  >
                    <button
                      type="button"
                      aria-pressed={viewMode === 'list'}
                      onClick={() => handleChangeViewMode('list')}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                        viewMode === 'list'
                          ? 'bg-[var(--elevated)] font-medium text-[var(--ink)] shadow-[var(--shadow-sm)]'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <LayoutList className="h-3.5 w-3.5" />
                      {zh ? '列表' : 'List'}
                    </button>
                    <button
                      type="button"
                      aria-pressed={viewMode === 'matrix'}
                      onClick={() => handleChangeViewMode('matrix')}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                        viewMode === 'matrix'
                          ? 'bg-[var(--elevated)] font-medium text-[var(--ink)] shadow-[var(--shadow-sm)]'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <Table2 className="h-3.5 w-3.5" />
                      {zh ? '对比矩阵' : 'Matrix'}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex max-w-full flex-wrap items-center gap-2">
              <div className="relative min-w-36 flex-1 sm:w-60 sm:flex-auto" hidden={!counts.total && !query}>
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-faint)]" />
                <input
                  type="search"
                  value={query}
                  maxLength={200}
                  onChange={(e) => { setSearchHits(null); setQuery(e.target.value); }}
                  placeholder={t.library.searchPlaceholder}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] py-1.5 pr-8 pl-8.5 text-[13px] text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:bg-[var(--elevated)] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label={zh ? '清除搜索' : 'Clear search'}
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
                hidden={!counts.total}
                aria-label={zh ? '排序方式' : 'Sort papers'}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <option value="created_desc">{t.library.sortNewest}</option>
                <option value="stars_desc">{zh ? '高星优先' : 'Most stars first'}</option>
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

              {counts.total > 0 && (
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
              )}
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
                    onClick={() => {
                      setPageIndex(0);
                      setStatusOverlay(id);
                      if (filter.kind !== 'starred') setStarLevel(0);
                    }}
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
              {showStarFilter && <StarFilter value={starLevel} onChange={level => {
                setPageIndex(0);
                setStarLevel(level);
              }} />}

              {(facets.venues.length > 0 || facets.years.length > 0 || counts.total > 0) && (
                <span className="mx-0.5 h-4 w-px bg-[var(--border)]" aria-hidden="true" />
              )}

              {facets.venues.length > 0 && (
                <select
                  aria-label={zh ? '按出处筛选' : 'Filter by venue'}
                  value={venueFilter}
                  onChange={(e) => { setPageIndex(0); setVenueFilter(e.target.value); }}
                  className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors focus:border-[var(--accent)] focus:outline-none ${
                    venueFilter
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <option value="">{zh ? '全部出处' : 'All venues'}</option>
                  {facets.venues.map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              )}

              {facets.years.length > 0 && (
                <select
                  aria-label={zh ? '按年份筛选' : 'Filter by year'}
                  value={yearFilter ?? ''}
                  onChange={(e) => { setPageIndex(0); setYearFilter(e.target.value ? Number(e.target.value) : null); }}
                  className={`rounded-full border px-2.5 py-0.5 text-[11.5px] tabular-nums transition-colors focus:border-[var(--accent)] focus:outline-none ${
                    yearFilter
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <option value="">{zh ? '全部年份' : 'All years'}</option>
                  {facets.years.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              )}

              <select
                aria-label={zh ? '按课题角色筛选' : 'Filter by role'}
                value={roleFilter}
                onChange={(e) => { setPageIndex(0); setRoleFilter(e.target.value as PaperRole); }}
                className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors focus:border-[var(--accent)] focus:outline-none ${
                  roleFilter
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                    : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                }`}
              >
                <option value="">{zh ? '全部角色' : 'All roles'}</option>
                {PAPER_ROLE_ORDER.map((r) => (
                  <option key={r} value={r}>{paperRoleLabel(r, lang)}</option>
                ))}
              </select>

              {(venueFilter || yearFilter || roleFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setPageIndex(0);
                    setVenueFilter('');
                    setYearFilter(null);
                    setRoleFilter('');
                  }}
                  className="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                >
                  <X className="h-3 w-3" />
                  {zh ? '重置' : 'Reset'}
                </button>
              )}

              {facets.missing_metadata > 0 && (
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => void handleBatchRefreshMissing()}
                  title={zh ? '自动从首页页眉、文件名及免费学术库补全缺少出处/年份/作者的论文' : 'Auto-fill missing venue, year, and authors'}
                  className="ml-auto inline-flex items-center gap-1 rounded-full border border-[var(--accent-ring)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent)] transition-colors hover:bg-[var(--shell-hover)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${batchBusy ? 'animate-spin' : ''}`} />
                  {zh ? `补全缺失题录 (${facets.missing_metadata})` : `Fill missing metadata (${facets.missing_metadata})`}
                </button>
              )}
            </div>
          )}
          {counts.total > 0 && !query.trim() && libGuideOpen && (
            <div id="library-tip" className="library-tip">
              <p>{libraryTip}</p>
              <div className="inline-flex items-center gap-2">
                {showLlmGuide && (
                  <button type="button" className="library-tip-link" onClick={() => onOpenSettings(true)}>
                    {t.library.llmGuideBtn}
                  </button>
                )}
                {showLlmGuide && onDismissLlmGuide && (
                  <button
                    type="button"
                    onClick={onDismissLlmGuide}
                    aria-label={t.library.dismissLlm}
                    title={t.library.dismissLlm}
                    className="rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setLibGuideOpen(false)}
                  aria-label={t.library.guideDismiss}
                  title={t.library.guideDismiss}
                  className="rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </header>
        <LibraryUpdateBanner />

        <div ref={resultsRef} className="lede-scroll flex-1 overflow-y-auto px-6 py-4">
          {lastRead && filter.kind === 'all' && statusOverlay === 'all' && !query.trim() && !pageIndex && (
            <button type="button"
              onClick={() => onOpenPaper(lastRead.id, { title: lastRead.title })}
              className="library-resume relative mb-4 flex w-full items-center gap-3 overflow-hidden rounded-xl border border-[var(--border)] px-3.5 py-2.5 text-left">
              <span className="library-bookmark" aria-hidden="true"><BookOpen size={15} /></span>
              <span className="shrink-0 text-[12px] font-medium text-[var(--accent)]">{zh ? '继续阅读' : 'Continue'}</span>
              <span className="min-w-0 flex-1" style={{ fontFamily: 'var(--font-reading-serif)' }}>
                <span className="block truncate text-[15px] font-medium text-[var(--ink)]">{lastRead.title}</span>
                {lastRead.last_read_excerpt && <span className="mt-0.5 block truncate text-[12.5px] text-[var(--ink-muted)]" style={{ fontFamily: 'var(--font-ui)' }}>
                  {lastRead.last_read_excerpt}
                </span>}
              </span>
              <span className="shrink-0 text-[11.5px] tabular-nums text-[var(--ink-muted)]">{Math.round(lastRead.scroll_ratio * 100)}%</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--accent)]" />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[var(--border)]/45"
              >
                <span
                  className="block h-full bg-[var(--accent)]/70"
                  style={{ width: `${Math.max(2, Math.round(lastRead.scroll_ratio * 100))}%` }}
                />
              </span>
            </button>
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
            <div className="library-empty">
              <div className="library-empty-paper" aria-hidden="true">
                <span />
              </div>
              <h2
                className="text-[26px] leading-snug font-semibold tracking-[-0.02em] text-[var(--ink)]"
                style={{ fontFamily: 'var(--font-reading-serif)' }}
              >
                {t.library.emptyTitle}
              </h2>
              <p className="mt-2 text-[14px] leading-relaxed text-[var(--ink-secondary)]">
                {t.library.emptyDesc}
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setDroppedBatch(undefined);
                    setImportOpen(true);
                  }}
                  className="library-empty-action library-empty-import"
                >
                  <Plus className="h-4 w-4" />
                  {t.library.importPdf}
                </button>
                <button
                  type="button"
                  disabled={loadingSample}
                  onClick={handleLoadSample}
                  className="library-empty-action"
                >
                  {loadingSample ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <BookOpen className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                  )}
                  {loadingSample ? t.library.loadingSample : t.library.trySample}
                </button>
              </div>
              <p className="mt-4 text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
                {modelStatus && modelStatus.state !== 'ready' ? t.library.modelHintMissing : t.library.sampleHint}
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
                  setStarLevel(0);
                  setVenueFilter('');
                  setYearFilter(null);
                  setRoleFilter('');
                  setFilter({ kind: 'all' });
                }}
                className="mt-3 rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-[12.5px] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                {t.library.clearFilter}
              </button>
            </div>
          ) : viewMode === 'matrix' && !query.trim() ? (
            <ComparisonMatrix
              papers={papers}
              allTags={allTagNames}
              scopeTitle={headingLabel()}
              columns={activeMatrixColumns}
              onColumnsChange={handleMatrixColumnsChange}
              onOpenPaper={onOpenPaper}
              onSaveCell={handleSaveMatrixCell}
              onWriteToCollectionNote={activeCollection ? handleWriteMatrixToCollectionNote : undefined}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="lede-library-table w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--border)] text-[11.5px] font-medium tracking-[0.04em] whitespace-nowrap uppercase text-[var(--ink-faint)]">
                    <th className="w-7 py-2.5 pr-1">
                      <input
                        type="checkbox"
                        aria-label={zh ? '全选本页论文' : 'Select all visible papers'}
                        checked={displayRows.length > 0 && displayRows.every((h) => selectedIds.has(h.paper.id))}
                        onChange={toggleSelectAllVisible}
                        className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                      />
                    </th>
                    <th className="w-[88px] py-2.5 pr-1" aria-label={t.nav.starred} />
                    <th className="min-w-[260px] py-2.5 pr-4">{t.library.colTitle}</th>
                    <th className="lede-col-author w-28 py-2.5 pr-2.5">{t.library.colFirstAuthor}</th>
                    <th className="w-20 py-2.5 pr-2.5">{t.library.colVenue}</th>
                    <th className="w-13 py-2.5 pr-2.5">{t.library.colYear}</th>
                    <th className="w-[74px] py-2.5 pr-2">{t.library.colStatus}</th>
                    <th className="lede-col-tags w-36 py-2.5 pr-2">{zh ? '标签' : 'Tags'}</th>
                    <th className={filter.kind === 'collection' ? 'w-20' : 'w-14'} />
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
                    const resources = (
                      <PaperResources paper={paper} expanded={isExpanded} onRead={open}
                        onOpenPaper={onOpenPaper} onOpenVocab={onOpenVocab} />
                    );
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
                          <td className="py-3 pr-1 align-top" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              aria-label={`${zh ? '选择' : 'Select'} ${paper.title}`}
                              checked={selectedIds.has(paper.id)}
                              onChange={() => toggleSelectPaper(paper.id)}
                              className={`mt-1 h-3.5 w-3.5 rounded accent-[var(--accent)] transition-opacity ${
                                selectedIds.size > 0 || selectedIds.has(paper.id)
                                  ? 'opacity-100'
                                  : 'opacity-25 group-hover:opacity-100 focus:opacity-100'
                              }`}
                            />
                          </td>
                          <td className="py-3 pr-1 align-top">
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
                              <PaperStars value={paper.star_level} onChange={level => setPaperStars(paper, level)} />
                            </div>
                          </td>
                          <td className="min-w-[260px] py-3 pr-4 align-top">
                            <div className="leading-snug">
                              <button type="button"
                                disabled={paper.parse_error_code === 'PDF_MISSING'}
                                className="inline text-left text-[15px] leading-[1.42] font-medium break-words text-[var(--ink)] group-hover:text-[var(--accent)]"
                                style={{ fontFamily: 'var(--font-reading-serif)' }}
                              >
                                {paper.title}
                              </button>
                              {paper.card?.role && PAPER_ROLE_META[paper.card.role] && (
                                <span
                                  className="ml-1.5 inline-block align-middle rounded-full border px-1.5 py-0.5 text-[10.5px] leading-none font-medium text-[var(--ink)]"
                                  style={{
                                    backgroundColor: PAPER_ROLE_META[paper.card.role].bgVar,
                                    borderColor: PAPER_ROLE_META[paper.card.role].borderVar,
                                  }}
                                >
                                  {paperRoleLabel(paper.card.role, lang)}
                                </span>
                              )}
                            </div>
                            {/* Compact inline author + tags fallback when container hides auxiliary columns */}
                            <div className="lede-compact-meta mt-1 hidden flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[var(--ink-muted)]">
                              {paper.first_author && <span className="lede-compact-author hidden">{paper.first_author}</span>}
                              <InlinePaperTags
                                paperTitle={paper.title}
                                tags={paper.tags}
                                allTags={allTagNames}
                                onSaveTags={(nextTags) => handleSaveMatrixCell(paper.id, { tags: nextTags })}
                                onSelectTag={(tg) => {
                                  setQuery('');
                                  setPageIndex(0);
                                  setFilter({ kind: 'tag', name: tg });
                                }}
                              />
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
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 empty:hidden">
                              {!isExpanded && resources}
                            </div>
                            {parseBadge(paper)}
                          </td>
                          <td className="lede-col-author py-3 pr-2.5 align-top text-[13px] text-[var(--ink-secondary)]">
                            {paper.first_author ? (
                              <span className="block max-w-[116px] truncate" title={paper.first_author}>
                                {paper.first_author}
                              </span>
                            ) : (
                              <span className="text-[var(--ink-faint)]">—</span>
                            )}
                          </td>
                          <td className="py-3 pr-2.5 align-top whitespace-nowrap">
                            {paper.venue_short ? (
                              <span
                                title={paper.arxiv_id ? `${paper.venue || paper.venue_short} · arXiv:${paper.arxiv_id}` : paper.venue}
                                className="inline-block max-w-[92px] truncate rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-secondary)]"
                              >
                                {paper.venue_short === 'arXiv' && paper.arxiv_id && /v\d+$/i.test(paper.arxiv_id)
                                  ? `arXiv ${paper.arxiv_id.match(/v\d+$/i)?.[0]}`
                                  : paper.venue_short}
                              </span>
                            ) : (
                              <span className="text-[13px] text-[var(--ink-faint)]">—</span>
                            )}
                          </td>
                          <td className="py-3 pr-2.5 align-top whitespace-nowrap text-[13px] tabular-nums text-[var(--ink-muted)]">
                            {paper.year ?? '—'}
                          </td>
                          <td className="py-3 pr-2 align-top whitespace-nowrap">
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
                          <td className="lede-col-tags py-3 pr-2 align-top">
                            <InlinePaperTags
                              paperTitle={paper.title}
                              tags={paper.tags}
                              allTags={allTagNames}
                              onSaveTags={(nextTags) => handleSaveMatrixCell(paper.id, { tags: nextTags })}
                              onSelectTag={(tg) => {
                                setQuery('');
                                setPageIndex(0);
                                setFilter({ kind: 'tag', name: tg });
                              }}
                            />
                          </td>
                          <td className="py-3 align-top text-right whitespace-nowrap">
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
                          <tr className="border-t-0 bg-[var(--surface-subtle)]/40">
                            <td colSpan={2} />
                            <td colSpan={7} className="pt-2 pr-4 pb-3">{resources}</td>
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

        {selectedIds.size > 0 && (
          <div
            role="region"
            aria-label={zh ? '批量操作工具栏' : 'Batch actions'}
            className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--elevated)]/96 px-3.5 py-2 text-[12px] shadow-[var(--shadow-dialog)] backdrop-blur-sm"
          >
            <span className="font-medium tabular-nums text-[var(--ink)]">
              {zh ? `已选 ${selectedIds.size} 篇` : `${selectedIds.size} selected`}
            </span>
            <span className="h-4 w-px bg-[var(--border)]" />
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => void handleBatchRefreshMissing(Array.from(selectedIds))}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 font-medium text-[var(--accent)] hover:bg-[var(--shell-hover)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${batchBusy ? 'animate-spin' : ''}`} />
              {zh ? '补全题录' : 'Refresh meta'}
            </button>
            {collections.length > 0 && (
              <select
                aria-label={zh ? '批量加入专栏' : 'Add to collection'}
                defaultValue=""
                disabled={batchBusy}
                onChange={(e) => {
                  const val = e.target.value;
                  e.target.value = '';
                  if (val) void handleBatchApply({ add_collection_id: val });
                }}
                className="min-w-[112px] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--ink-secondary)]"
              >
                <option value="">{zh ? '加入专栏…' : 'Add to collection…'}</option>
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            )}
            <select
              aria-label={zh ? '批量设置阅读状态' : 'Set reading status'}
              defaultValue=""
              disabled={batchBusy}
              onChange={(e) => {
                const val = e.target.value as ReadingStatus | '';
                e.target.value = '';
                if (val) void handleBatchApply({ reading_status: val });
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--ink-secondary)]"
            >
              <option value="">{zh ? '改状态…' : 'Status…'}</option>
              <option value="unread">{t.library.statusUnread}</option>
              <option value="reading">{t.library.statusReading}</option>
              <option value="done">{t.library.statusDone}</option>
            </select>
            <select
              aria-label={zh ? '批量设置课题角色' : 'Set research role'}
              defaultValue=""
              disabled={batchBusy}
              onChange={(e) => {
                const val = e.target.value as PaperRole;
                e.target.value = '';
                if (val) void handleBatchApply({ role: val });
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[12px] text-[var(--ink-secondary)]"
            >
              <option value="">{zh ? '设角色…' : 'Role…'}</option>
              {PAPER_ROLE_ORDER.map((r) => (
                <option key={r} value={r}>{paperRoleLabel(r, lang)}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => void handleBatchCopyBibtex()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)] disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5" />
              BibTeX
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="rounded-lg px-2 py-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              {zh ? '取消' : 'Clear'}
            </button>
          </div>
        )}

        {toast && (
          <div role="status" className="pointer-events-none fixed bottom-6 left-1/2 z-40 -translate-x-1/2 rounded-full bg-[var(--accent)] px-4 py-2 text-[12.5px] font-medium text-[var(--accent-contrast)] shadow-[var(--shadow-popover)]">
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
          onCollectionCreated={item => setCollections(prev => [...prev.filter(c => c.id !== item.id), item])}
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
          localStorage.removeItem('lede.readerGuideDismissed');
          setLibGuideOpen(true);
        }}
      />
    </div>
  );
}
