import { useEffect, useState } from 'react';
import { RefreshCw, RotateCw, Trash2, X } from 'lucide-react';
import { api } from '../../api/client';
import type { Collection, Paper, ReadingStatus } from '../../api/types';
import { useI18n } from '../../i18n';

interface PaperMetaDrawerProps {
  paper: Paper | null;
  collections: Collection[];
  onClose: () => void;
  onUpdated: (paper: Paper) => void;
  onDeleted: (paperId: string) => void;
}

export function PaperMetaDrawer({ paper, collections, onClose, onUpdated, onDeleted }: PaperMetaDrawerProps) {
  const { t } = useI18n();
  const [title, setTitle] = useState('');
  const [authorsText, setAuthorsText] = useState('');
  const [venue, setVenue] = useState('');
  const [venueShort, setVenueShort] = useState('');
  const [year, setYear] = useState('');
  const [doi, setDoi] = useState('');
  const [arxivId, setArxivId] = useState('');
  const [oneLiner, setOneLiner] = useState('');
  const [status, setStatus] = useState<ReadingStatus>('unread');
  const [selectedCols, setSelectedCols] = useState<string[]>([]);
  const [tagsText, setTagsText] = useState('');
  const [abstract, setAbstract] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const hydrate = (p: Paper) => {
    setTitle(p.title);
    setAuthorsText(p.authors.join('\n'));
    setVenue(p.venue);
    setVenueShort(p.venue_short);
    setYear(p.year ? String(p.year) : '');
    setDoi(p.doi);
    setArxivId(p.arxiv_id);
    setOneLiner(p.one_liner);
    setStatus(p.reading_status);
    setSelectedCols(p.collection_ids);
    setTagsText(p.tags.join(', '));
    setAbstract(p.abstract);
  };

  useEffect(() => {
    if (paper) {
      hydrate(paper);
      setSavedNotice(false);
    }
  }, [paper]);

  if (!paper) return null;

  const toggleCollection = (cid: string) => {
    setSelectedCols((prev) => (prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid]));
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(false);
    try {
      const authors = authorsText
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tags = tagsText
        .split(/[,，]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedYear = year.trim() ? Number(year.trim()) : null;
      const body: Record<string, unknown> = {
        title,
        authors,
        venue,
        venue_short: venueShort,
        doi,
        arxiv_id: arxivId,
        one_liner: oneLiner,
        reading_status: status,
        collection_ids: selectedCols,
        tags,
        abstract,
      };
      if (parsedYear && Number.isInteger(parsedYear) && parsedYear >= 1800 && parsedYear <= 2100) {
        body.year = parsedYear;
      } else {
        body.clear_year = true;
      }
      const updated = await api.updatePaper(paper.id, body);
      onUpdated(updated);
      hydrate(updated);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1800);
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const updated = await api.refreshMetadata(paper.id);
      onUpdated(updated);
      hydrate(updated);
    } finally {
      setRefreshing(false);
    }
  };

  const handleReparse = async () => {
    const updated = await api.retryPaper(paper.id);
    onUpdated(updated);
    onClose();
  };

  const handleDelete = async () => {
    if (!window.confirm(t.library.deleteConfirm)) return;
    await api.deletePaper(paper.id);
    onDeleted(paper.id);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="flex-1 bg-[var(--backdrop)]" onClick={onClose} />
      <aside className="flex h-full w-full max-w-[420px] flex-col border-l border-[var(--border)] bg-[var(--elevated)] shadow-[var(--shadow-dialog)]">
        <header className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">{t.meta.drawerTitle}</h2>
          <div className="flex items-center gap-1.5">
            {!paper.is_sample && (
              <button
                type="button"
                onClick={handleReparse}
                title={t.reader.reparsePdf}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
              >
                <RotateCw className="h-3 w-3" />
                {t.library.retry}
              </button>
            )}
            <button
              type="button"
              disabled={refreshing}
              onClick={handleRefresh}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? t.meta.refreshing : t.meta.refresh}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="lede-scroll flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-[13px]">
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.title}</span>
            <textarea
              rows={2}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.oneLiner}</span>
            <textarea
              rows={2}
              value={oneLiner}
              onChange={(e) => setOneLiner(e.target.value)}
              placeholder={t.meta.oneLinerPlaceholder}
              className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.authors}</span>
            <textarea
              rows={3}
              value={authorsText}
              onChange={(e) => setAuthorsText(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12.5px]"
            />
          </label>
          <div className="grid grid-cols-3 gap-2.5">
            <label className="col-span-2 block">
              <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.venueShort}</span>
              <input
                value={venueShort}
                onChange={(e) => setVenueShort(e.target.value)}
                placeholder="ACL / CVPR"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.year}</span>
              <input
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="2025"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 tabular-nums"
              />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.venue}</span>
            <input
              value={venue}
              onChange={(e) => setVenue(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px]"
            />
          </label>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.doi}</span>
              <input
                value={doi}
                onChange={(e) => setDoi(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.arxiv}</span>
              <input
                value={arxivId}
                onChange={(e) => setArxivId(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
              />
            </label>
          </div>

          <div>
            <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.status}</span>
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5">
              {(['unread', 'reading', 'done'] as ReadingStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatus(st)}
                  className={`rounded-md px-3 py-1 text-[12px] font-medium ${
                    status === st ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {st === 'unread' ? t.library.statusUnread : st === 'reading' ? t.library.statusReading : t.library.statusDone}
                </button>
              ))}
            </div>
          </div>

          {collections.length > 0 && (
            <div>
              <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.collections}</span>
              <div className="flex flex-wrap gap-1.5">
                {collections.map((c) => {
                  const checked = selectedCols.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggleCollection(c.id)}
                      className={`rounded-full border px-2.5 py-0.5 text-[12px] transition-colors ${
                        checked
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]'
                      }`}
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.tags}</span>
            <input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="fusion, baseline, survey"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px]"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-[var(--ink-muted)]">{t.meta.abstract}</span>
            <textarea
              rows={5}
              value={abstract}
              onChange={(e) => setAbstract(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12.5px] leading-relaxed"
            />
          </label>
        </div>

        <footer className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={handleDelete}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] text-[var(--danger)] hover:bg-[var(--danger-soft)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t.meta.deletePaper}
          </button>
          <div className="flex items-center gap-2.5">
            {savedNotice && <span className="text-[12px] text-[var(--accent)]">{t.meta.saved}</span>}
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]"
            >
              {t.meta.save}
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
