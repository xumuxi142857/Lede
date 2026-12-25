import { useEffect, useState } from 'react';
import { RefreshCw, RotateCw, Trash2, X } from 'lucide-react';
import { api } from '../../api/client';
import type { Collection, Paper, PaperRole, ReadingStatus } from '../../api/types';
import { useI18n } from '../../i18n';
import { DEFAULT_METADATA_OPTIONS, MetadataChoices } from './MetadataChoices';
import { PAPER_ROLE_META, PAPER_ROLE_ORDER, normalizeCard, paperRoleLabel } from '../knowledge/researchCardMeta';

interface PaperMetaDrawerProps {
  paper: Paper | null;
  collections: Collection[];
  onClose: () => void;
  onUpdated: (paper: Paper) => void;
  onDeleted: (paperId: string) => void;
}

export function PaperMetaDrawer(props: PaperMetaDrawerProps) {
  return props.paper ? <MetadataForm key={props.paper.id} {...props} initial={props.paper} /> : null;
}

function MetadataForm({ initial, collections, onClose, onUpdated, onDeleted }: PaperMetaDrawerProps & { initial: Paper }) {
  const [paper, setPaper] = useState(initial);
  const { t, lang } = useI18n();
  const zh = lang === 'zh';
  const [title, setTitle] = useState(initial.title);
  const [authorsText, setAuthorsText] = useState(initial.authors.join('\n'));
  const [venue, setVenue] = useState(initial.venue);
  const [venueShort, setVenueShort] = useState(initial.venue_short);
  const [year, setYear] = useState(String(initial.year ?? ''));
  const [doi, setDoi] = useState(initial.doi);
  const [arxivId, setArxivId] = useState(initial.arxiv_id);
  const [oneLiner, setOneLiner] = useState(initial.one_liner);
  const [role, setRole] = useState<PaperRole>(() => normalizeCard(initial.card).role);
  const [status, setStatus] = useState<ReadingStatus>(initial.reading_status);
  const [selectedCols, setSelectedCols] = useState<string[]>(initial.collection_ids);
  const [tagsText, setTagsText] = useState(initial.tags.join(', '));
  const [abstract, setAbstract] = useState(initial.abstract);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [options, setOptions] = useState(DEFAULT_METADATA_OPTIONS);
  const [error, setError] = useState('');

  const hydrate = (p: Paper) => {
    setPaper(p);
    setTitle(p.title);
    setAuthorsText(p.authors.join('\n'));
    setVenue(p.venue);
    setVenueShort(p.venue_short);
    setYear(p.year ? String(p.year) : '');
    setDoi(p.doi);
    setArxivId(p.arxiv_id);
    setOneLiner(p.one_liner);
    setRole(normalizeCard(p.card).role);
    setStatus(p.reading_status);
    setSelectedCols(p.collection_ids);
    setTagsText(p.tags.join(', '));
    setAbstract(p.abstract);
  };

  const hasChanges = title !== paper.title || authorsText !== paper.authors.join('\n') ||
    venue !== paper.venue || venueShort !== paper.venue_short || year !== String(paper.year ?? '') ||
    doi !== paper.doi || arxivId !== paper.arxiv_id || oneLiner !== paper.one_liner ||
    role !== normalizeCard(paper.card).role ||
    status !== paper.reading_status || selectedCols !== paper.collection_ids ||
    tagsText !== paper.tags.join(', ') || abstract !== paper.abstract;

  useEffect(() => {
    // A reader progress update or completed lookup must not discard an in-progress edit.
    if (!hasChanges && initial !== paper && !saving && !refreshing) hydrate(initial);
  }, [hasChanges, initial, paper, refreshing, saving]);

  const toggleCollection = (cid: string) => {
    setSelectedCols((prev) => (prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid]));
  };

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice(false);
    setError('');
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
      if (parsedYear !== null && (!Number.isInteger(parsedYear) || parsedYear < 1800 || parsedYear > 2100)) {
        setError(zh ? '请输入 1800 至 2100 之间的年份。' : 'Enter a year between 1800 and 2100.');
        return;
      }
      // Only touched fields should become manual overrides, especially during background enrichment.
      const body: Record<string, unknown> = {};
      if (title !== paper.title) body.title = title;
      if (authorsText !== paper.authors.join('\n')) body.authors = authors;
      if (venue !== paper.venue) body.venue = venue;
      if (venueShort !== paper.venue_short) body.venue_short = venueShort;
      if (doi !== paper.doi) body.doi = doi;
      if (arxivId !== paper.arxiv_id) body.arxiv_id = arxivId;
      if (oneLiner !== paper.one_liner) body.one_liner = oneLiner;
      if (role !== normalizeCard(paper.card).role) body.card = { role };
      if (status !== paper.reading_status) body.reading_status = status;
      if (selectedCols !== paper.collection_ids) body.collection_ids = selectedCols;
      if (tagsText !== paper.tags.join(', ')) body.tags = tags;
      if (abstract !== paper.abstract) body.abstract = abstract;
      if (parsedYear !== paper.year) {
        if (parsedYear === null) body.clear_year = true;
        else body.year = parsedYear;
      }
      const updated = await api.updatePaper(paper.id, body);
      onUpdated(updated);
      hydrate(updated);
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1800);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setError('');
    try {
      const updated = await api.refreshMetadata(paper.id, options);
      onUpdated(updated);
      hydrate(updated);
      setShowOptions(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleReparse = async () => {
    try {
      const updated = await api.retryPaper(paper.id);
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(String(err));
    }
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
                disabled={saving || refreshing || hasChanges || !['ready', 'failed'].includes(paper.parse_status)}
                title={t.reader.reparsePdf}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] disabled:opacity-50"
              >
                <RotateCw className="h-3 w-3" />
                {zh ? '重新解析' : 'Reparse'}
              </button>
            )}
            <button
              type="button"
              disabled={refreshing || saving || paper.parse_status !== 'ready'}
              aria-expanded={showOptions}
              onClick={() => {
                setShowOptions(!showOptions);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? t.meta.refreshing : (zh ? '补全题录' : 'Metadata')}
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

        {showOptions && (
          <div className="space-y-2 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
            <MetadataChoices options={options} onChange={setOptions} disabled={refreshing} />
            {hasChanges && <p className="text-[12px] text-[var(--ink-muted)]">
              {zh ? '请先保存当前修改。' : 'Save your edits before fetching metadata.'}
            </p>}
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing || hasChanges}
              className="rounded-lg bg-[var(--accent)] px-3 py-1 text-[12px] text-[var(--accent-contrast)] disabled:opacity-45"
            >
              {refreshing ? t.meta.refreshing : (!options.online_metadata && !options.llm_metadata ? (zh ? '仅本地重提题录' : 'Re-extract locally') : (zh ? '确认补全' : 'Fetch metadata'))}
            </button>
          </div>
        )}
        {error && <p role="alert" className="px-5 py-2 text-[12px] text-[var(--danger)]">{error}</p>}
        <fieldset disabled={refreshing || saving} className="lede-scroll min-h-0 min-w-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4 text-[13px]">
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
            <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-muted)]">
              {zh ? '课题角色' : 'Research role'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {PAPER_ROLE_ORDER.map((r) => {
                const spec = PAPER_ROLE_META[r];
                const active = role === r;
                return (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setRole(active ? '' : r)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors ${
                      active
                        ? 'font-medium text-[var(--ink)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]'
                    }`}
                    style={active ? { backgroundColor: spec.bgVar, borderColor: spec.borderVar } : undefined}
                  >
                    {paperRoleLabel(r, lang)}
                  </button>
                );
              })}
            </div>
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
        </fieldset>

        <footer className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
          <button
            type="button"
            onClick={handleDelete}
            disabled={refreshing || saving}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] text-[var(--danger)] hover:bg-[var(--danger-soft)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t.meta.deletePaper}
          </button>
          <div className="flex items-center gap-2.5">
            {savedNotice && <span className="text-[12px] text-[var(--accent)]">{t.meta.saved}</span>}
            <button
              type="button"
              disabled={saving || refreshing}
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
