import { useCallback, useEffect, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  Loader2,
  Plus,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { Collection, LibraryCounts, ModelStatus, Paper, ReadingStatus, SearchHit, TagItem, ThemeId } from '../api/types';
import { LibrarySidebar, type LibraryFilter } from '../components/library/LibrarySidebar';
import { PaperMetaDrawer } from '../components/library/PaperMetaDrawer';
import { ImportModal } from '../components/modals/ImportModal';
import { ResizableHandle } from '../components/ui/ResizableHandle';
import { useI18n } from '../i18n';

interface LibraryPageProps {
  onOpenPaper: (paperId: string) => void;
  onOpenVocab: () => void;
  onOpenSettings: () => void;
  modelStatus: ModelStatus | null;
  refreshSignal: number;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
}

function renderSnippet(raw: string) {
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
  onOpenPaper,
  onOpenVocab,
  onOpenSettings,
  modelStatus,
  refreshSignal,
  theme,
  onThemeChange,
}: LibraryPageProps) {
  const { t } = useI18n();
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const raw = Number(localStorage.getItem('lede.libSidebarW'));
    return raw >= 190 && raw <= 360 ? raw : 246;
  });
  const [filter, setFilter] = useState<LibraryFilter>({ kind: 'all' });
  const [sort, setSort] = useState('created_desc');
  const [papers, setPapers] = useState<Paper[]>([]);
  const [counts, setCounts] = useState<LibraryCounts>({
    total: 0, starred: 0, unread: 0, reading: 0, done: 0, active_jobs: 0,
  });
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [vocabCount, setVocabCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [editingPaper, setEditingPaper] = useState<Paper | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[] | undefined>(undefined);
  const [windowDrag, setWindowDrag] = useState(false);
  const [loadingSample, setLoadingSample] = useState(false);
  const [toast, setToast] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2600);
  };

  const loadAll = useCallback(async () => {
    const params = {
      collection_id: filter.kind === 'collection' ? filter.id : null,
      tag: filter.kind === 'tag' ? filter.name : null,
      status: filter.kind === 'status' ? filter.status : null,
      starred: filter.kind === 'starred' ? true : undefined,
      sort,
    };
    const [pRes, cRes, tRes, vRes] = await Promise.all([
      api.listPapers(params),
      api.listCollections(),
      api.listTags(),
      api.listVocab({}),
    ]);
    setPapers(pRes.items);
    setCounts(pRes.counts);
    setCollections(cRes.items);
    setTags(tRes.items);
    setVocabCount(vRes.total);
    setLoading(false);
  }, [filter, sort]);

  useEffect(() => {
    loadAll().catch(() => setLoading(false));
  }, [loadAll, refreshSignal]);

  // Poll gently while local parsing / metadata extraction tasks are running.
  useEffect(() => {
    if (counts.active_jobs <= 0) return;
    const timer = window.setInterval(() => {
      loadAll().catch(() => {});
    }, 1200);
    return () => window.clearInterval(timer);
  }, [counts.active_jobs, loadAll]);

  // Debounced cross-paper full-text search.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchHits(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.search(trimmed);
        setSearchHits(res.items);
      } catch {
        setSearchHits([]);
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, refreshSignal]);

  const handleLoadSample = async () => {
    if (loadingSample) return;
    setLoadingSample(true);
    try {
      const res = await api.loadSample();
      await loadAll();
      onOpenPaper(res.paper.id);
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

  const handleRetry = async (paper: Paper) => {
    const updated = await api.retryPaper(paper.id);
    setPapers((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    loadAll().catch(() => {});
  };

  const headingLabel = () => {
    if (query.trim()) return `“${query.trim()}”`;
    if (filter.kind === 'all') return t.nav.allPapers;
    if (filter.kind === 'starred') return t.nav.starred;
    if (filter.kind === 'tag') return `#${filter.name}`;
    if (filter.kind === 'status') {
      return filter.status === 'unread'
        ? t.nav.unread
        : filter.status === 'reading'
          ? t.nav.reading
          : t.nav.done;
    }
    return collections.find((c) => c.id === filter.id)?.name ?? t.nav.collections;
  };

  const handleDropOnMain = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setWindowDrag(false);
    const pdfs = Array.from(e.dataTransfer.files).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (pdfs.length === 0) return;
    // Direct drop uploads immediately into the active collection — zero extra dialog clicks.
    const targetCol = filter.kind === 'collection' ? filter.id : null;
    try {
      await api.uploadPdfs(pdfs, targetCol);
      showToast(`${t.library.dropUploaded} (${pdfs.length})`);
      loadAll().catch(() => {});
    } catch {
      setDroppedFiles(pdfs);
      setImportOpen(true);
    }
  };

  const handleQuickDelete = async (paper: Paper) => {
    if (!window.confirm(t.library.deleteConfirm)) return;
    await api.deletePaper(paper.id);
    loadAll().catch(() => {});
  };

  const displayRows: Array<{ paper: Paper; snippet?: string; matchField?: string }> =
    searchHits !== null
      ? searchHits.map((h) => ({ paper: h.paper, snippet: h.snippet, matchField: h.match_field }))
      : papers.map((p) => ({ paper: p }));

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
    if (paper.parse_status === 'ready') return null;
    if (paper.parse_status === 'failed') {
      const tip = paper.parse_error_code === 'SCANNED_PDF_UNSUPPORTED' ? t.library.scannedError : paper.parse_error;
      return (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--danger)]">
          <span className="inline-flex items-center gap-1" title={tip}>
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {paper.parse_error_code === 'SCANNED_PDF_UNSUPPORTED' ? t.library.scannedError : `${t.library.parseFailed}: ${tip || 'Error'}`}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleRetry(paper);
            }}
            className="inline-flex items-center gap-1 rounded border border-[var(--danger)] px-1.5 py-0.5 text-[11px] hover:bg-[var(--danger-soft)]"
          >
            <RotateCw className="h-2.5 w-2.5" />
            {t.library.retry}
          </button>
        </div>
      );
    }
    const labelMap = {
      queued: t.library.parseQueued,
      downloading_model: t.library.parseDownloading,
      parsing: `${t.library.parseParsing} ${paper.parse_progress}%`,
      extracting_meta: t.library.parseMeta,
    };
    return (
      <div className="mt-1 inline-flex items-center gap-1.5 text-[11.5px] text-[var(--accent)]">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span>{labelMap[paper.parse_status]}</span>
      </div>
    );
  };

  const matchLabel = (field?: string) => {
    if (field === 'note') return t.library.matchNote;
    if (field === 'highlight') return t.library.matchHighlight;
    if (field === 'one_liner') return t.library.matchTakeaway;
    return t.library.matchBody;
  };

  return (
    <div
      className="lede-shell flex h-full w-full overflow-hidden"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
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
          setFilter(next);
        }}
        counts={counts}
        collections={collections}
        tags={tags}
        onRefresh={() => loadAll().catch(() => {})}
        onOpenVocab={onOpenVocab}
        onOpenSettings={onOpenSettings}
        vocabCount={vocabCount}
        theme={theme}
        onThemeChange={onThemeChange}
      />
      <ResizableHandle
        side="left"
        width={sidebarWidth}
        min={196}
        max={340}
        onChange={setSidebarWidth}
        onCommit={(w) => localStorage.setItem('lede.libSidebarW', String(w))}
      />

      {/* Primary paper surface */}
      <main className="relative flex min-w-0 flex-1 flex-col bg-[var(--surface)]">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-7 py-4">
          <div className="flex items-baseline gap-2.5">
            <h1
              className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink)]"
              style={{ fontFamily: 'var(--font-reading-serif)' }}
            >
              {headingLabel()}
            </h1>
            <span className="text-[12.5px] tabular-nums text-[var(--ink-faint)]">{displayRows.length}</span>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="relative w-64 sm:w-76">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-faint)]" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.library.searchPlaceholder}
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
              onChange={(e) => setSort(e.target.value)}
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
              onClick={() => {
                setDroppedFiles(undefined);
                setImportOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--accent-contrast)] transition-colors hover:bg-[var(--accent-hover)]"
            >
              <Plus className="h-4 w-4" />
              {t.library.importPdf}
            </button>
          </div>
        </header>

        <div className="lede-scroll flex-1 overflow-y-auto px-7 py-5">
          {loading ? (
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
                    setDroppedFiles(undefined);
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
                  {loadingSample ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-[var(--accent)]" />}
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
                    <th className="w-8 py-2.5 pr-1" />
                    <th className="py-2.5 pr-5">{t.library.colTitle}</th>
                    <th className="w-36 py-2.5 pr-3">{t.library.colFirstAuthor}</th>
                    <th className="w-36 py-2.5 pr-3">{t.library.colSecondAuthor}</th>
                    <th className="w-28 py-2.5 pr-3">{t.library.colVenue}</th>
                    <th className="w-16 py-2.5 pr-3">{t.library.colYear}</th>
                    <th className="w-24 py-2.5 pr-2">{t.library.colStatus}</th>
                    <th className="w-18 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {displayRows.map(({ paper, snippet, matchField }) => (
                    <tr
                      key={paper.id}
                      onClick={() => paper.parse_status === 'ready' && onOpenPaper(paper.id)}
                      className={`group transition-colors ${
                        paper.parse_status === 'ready' ? 'cursor-pointer hover:bg-[var(--surface-subtle)]' : 'opacity-90'
                      }`}
                    >
                      <td className="py-3.5 pr-1 align-top">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleStar(paper);
                          }}
                          aria-label="Toggle star"
                          className={`mt-0.5 rounded p-0.5 transition-colors ${
                            paper.starred
                              ? 'text-[#c7911d]'
                              : 'text-[var(--ink-faint)] opacity-40 hover:opacity-100 group-hover:opacity-80'
                          }`}
                        >
                          <Star className="h-3.5 w-3.5" fill={paper.starred ? 'currentColor' : 'none'} />
                        </button>
                      </td>
                      <td className="py-3.5 pr-5 align-top">
                        <div className="flex items-start gap-2">
                          <span
                            className="text-[15px] leading-snug font-medium text-[var(--ink)] group-hover:text-[var(--accent)]"
                            style={{ fontFamily: 'var(--font-reading-serif)' }}
                          >
                            {paper.title}
                          </span>
                        </div>
                        {paper.one_liner && (
                          <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
                            {paper.one_liner}
                          </p>
                        )}
                        {snippet && (
                          <p className="mt-1.5 rounded-md border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)]">
                            <span className="mr-1.5 font-medium text-[var(--accent)]">{matchLabel(matchField)}</span>
                            {renderSnippet(snippet)}
                          </p>
                        )}
                        {paper.tags.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {paper.tags.map((tg) => (
                              <span
                                key={tg}
                                className="rounded bg-[var(--shell)] px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)]"
                              >
                                #{tg}
                              </span>
                            ))}
                          </div>
                        )}
                        {parseBadge(paper)}
                      </td>
                      <td className="py-3.5 pr-3 align-top text-[13px] text-[var(--ink-secondary)]">
                        {paper.first_author || <span className="text-[var(--ink-faint)]">—</span>}
                      </td>
                      <td className="py-3.5 pr-3 align-top text-[13px] text-[var(--ink-muted)]">
                        {paper.second_author || <span className="text-[var(--ink-faint)]">—</span>}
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
                              setEditingPaper(paper);
                            }}
                            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                          </button>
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
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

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
          setEditingPaper(updated);
          loadAll().catch(() => {});
        }}
        onDeleted={() => loadAll().catch(() => {})}
      />

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        collections={collections}
        defaultCollectionId={filter.kind === 'collection' ? filter.id : null}
        modelStatus={modelStatus}
        initialFiles={droppedFiles}
        onImported={() => loadAll().catch(() => {})}
      />
    </div>
  );
}
