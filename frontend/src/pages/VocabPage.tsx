import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, BookMarked, Download, Search, Trash2, Volume2 } from 'lucide-react';
import { api } from '../api/client';
import type { Collection, Paper, VocabEntry } from '../api/types';
import { useI18n } from '../i18n';
import { speakEnglish } from '../utils/safeMarkdown';

interface VocabPageProps {
  isActive: boolean;
  initialPaperId?: string | null;
  onBack: () => void;
  onJumpToPaper: (paperId: string, blockId: string, vocabId: string) => void;
}

export function VocabPage({ initialPaperId = null, isActive, onBack, onJumpToPaper }: VocabPageProps) {
  const { t, lang } = useI18n();
  const [entries, setEntries] = useState<VocabEntry[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [papers, setPapers] = useState<Pick<Paper, 'id' | 'title'>[]>([]);
  const [q, setQ] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [paperId, setPaperId] = useState(initialPaperId ?? '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    setPaperId(initialPaperId ?? '');
    setQ('');
    setCollectionId('');
  }, [initialPaperId]);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    api.listCollections().then(({ items }) => {
      if (cancelled) return;
      setCollections(items);
      setCollectionId((id) => items.some((c) => c.id === id) ? id : '');
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isActive]);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.listVocab({
          collection_id: collectionId || undefined,
          paper_id: paperId || undefined,
          q: q.trim() || undefined,
        });
        if (cancelled) return;
        setEntries(res.items);
        setPapers(res.papers);
        if (paperId && !res.papers.some((p) => p.id === paperId)) setPaperId('');
        setError('');
      } catch (err) {
        if (!cancelled) setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, q ? 120 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [collectionId, paperId, q, isActive, refresh]);

  const handleDelete = async (id: string) => {
    try {
      await api.deleteVocab(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
      setRefresh((n) => n + 1);
    } catch (err) {
      setError(String(err));
    }
  };

  const exportUrl = (format: 'md' | 'csv') => {
    const qs = new URLSearchParams({ format });
    if (collectionId) qs.set('collection_id', collectionId);
    if (paperId) qs.set('paper_id', paperId);
    if (q.trim()) qs.set('q', q.trim());
    return `/api/vocab/export?${qs.toString()}`;
  };

  return (
    <div className="lede-shell flex h-full flex-col bg-[var(--surface)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--shell)] px-6 py-3.5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <ArrowLeft className="h-4 w-4" />
            {t.reader.back}
          </button>
          <span className="h-4 w-px bg-[var(--border-strong)]" />
          <div className="flex items-baseline gap-2">
            <h1
              className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--ink)]"
              style={{ fontFamily: 'var(--font-reading-serif)' }}
            >
              {t.vocab.title}
            </h1>
            <span className="text-[12px] tabular-nums text-[var(--ink-faint)]">
              {entries.length} {t.vocab.countSuffix}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <a
            href={exportUrl('md')}
            download
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]"
          >
            <Download className="h-3.5 w-3.5" />
            {t.vocab.exportMd}
          </a>
          <a
            href={exportUrl('csv')}
            download
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] no-underline hover:bg-[var(--surface-subtle)] hover:text-[var(--ink)]"
          >
            <Download className="h-3.5 w-3.5" />
            {t.vocab.exportCsv}
          </a>
        </div>
      </header>

      <div className="lede-scroll flex-1 overflow-y-auto bg-[var(--surface)]">
        <div className="mx-auto max-w-4xl px-6 py-7">
          <p className="mb-5 text-[13.5px] text-[var(--ink-muted)]">{t.vocab.subtitle}</p>

          <div className="mb-6 flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-faint)]" />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t.vocab.searchPlaceholder}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--elevated)] py-2 pr-3 pl-8.5 text-[13px]"
              />
            </div>
            <select
              value={collectionId}
              onChange={(e) => setCollectionId(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-2 text-[13px] text-[var(--ink-secondary)]"
            >
              <option value="">{t.vocab.allCollections}</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              value={paperId}
              onChange={(e) => setPaperId(e.target.value)}
              className="max-w-[240px] rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-3 py-2 text-[13px] text-[var(--ink-secondary)]"
            >
              <option value="">{t.vocab.allPapers}</option>
              {papers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <p role="alert" className="my-4 text-[13px] text-[var(--danger)]">
              {error} <button className="underline" onClick={() => setRefresh((n) => n + 1)}>{t.library.retry}</button>
            </p>
          )}
          {!error && !loading && entries.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-6 py-16 text-center">
              <BookMarked className="mb-3 h-8 w-8 text-[var(--ink-faint)]" />
              <p className="max-w-md text-[13.5px] leading-relaxed text-[var(--ink-muted)]">
                {q || collectionId || paperId ? (lang === 'zh' ? '没有匹配的生词' : 'No words match these filters') : t.vocab.empty}
              </p>
              {(q || collectionId || paperId) && (
                <button className="mt-2 text-[13px] text-[var(--accent)]" onClick={() => { setQ(''); setCollectionId(''); setPaperId(''); }}>
                  {t.library.clearFilter}
                </button>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border)] border-t border-b border-[var(--border)]">
              {entries.map((entry) => (
                <li key={entry.id} className="group py-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span
                          className="text-[18px] font-semibold tracking-[-0.01em] text-[var(--ink)]"
                          style={{ fontFamily: 'var(--font-reading-serif)' }}
                        >
                          {entry.term}
                        </span>
                        {entry.phonetic && (
                          <span className="text-[12.5px] text-[var(--ink-faint)]" style={{ fontFamily: 'var(--font-mono)' }}>
                            {entry.phonetic}
                          </span>
                        )}
                        {entry.pos && (
                          <span className="text-[12px] italic text-[var(--accent)]">{entry.pos}</span>
                        )}
                        <button
                          type="button"
                          onClick={() => speakEnglish(entry.term)}
                          title={t.reader.pronounce}
                          className="rounded p-1 text-[var(--ink-faint)] hover:bg-[var(--shell-hover)] hover:text-[var(--accent)]"
                        >
                          <Volume2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <p className="mt-1 text-[14px] text-[var(--ink)]">{entry.meaning}</p>
                      {entry.source_sentence && (
                        <button
                          type="button"
                          onClick={() => onJumpToPaper(entry.paper_id, entry.block_id, entry.id)}
                          className="mt-2 block w-full rounded-lg border border-transparent bg-[var(--surface-subtle)] px-3 py-2 text-left transition-colors hover:border-[var(--border-strong)]"
                        >
                          <p
                            className="text-[13px] leading-relaxed text-[var(--ink-secondary)]"
                            style={{ fontFamily: 'var(--font-reading-serif)' }}
                          >
                            “{entry.source_sentence}”
                          </p>
                          <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--ink-faint)]">
                            <span className="truncate">{entry.paper_title}</span>
                            {entry.paper_venue_short && <span>· {entry.paper_venue_short}</span>}
                            {entry.paper_year && <span>{entry.paper_year}</span>}
                            <span className="ml-auto inline-flex shrink-0 items-center gap-0.5 font-medium text-[var(--accent)]">
                              {t.vocab.jumpBack}
                              <ArrowUpRight className="h-3 w-3" />
                            </span>
                          </div>
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDelete(entry.id)}
                      aria-label={t.nav.delete}
                      className="mt-1 rounded-lg p-1.5 text-[var(--ink-faint)] opacity-0 transition-opacity hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] group-hover:opacity-100 focus:opacity-100"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
