import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowUpRight, BookMarked, ChevronLeft, ChevronRight, Download, Eye,
  EyeOff, FileText, PencilLine, Search, Trash2, Volume2, X,
} from 'lucide-react';
import { VocabNote } from '../components/notes/VocabNote';
import { ModalDialog } from '../components/ui/ModalDialog';
import { contextParts, groupContexts, termKey } from './vocabContext';
import '../styles/vocabulary.css';
import { api } from '../api/client';
import type { Collection, Paper, VocabEntry, VocabLevel } from '../api/types';
import { useI18n } from '../i18n';
import { speakEnglish } from '../utils/safeMarkdown';

interface VocabPageProps {
  isActive: boolean;
  initialVocabId?: string;
  navSeq?: number;
  backToPaper?: boolean;
  initialPaperId?: string | null;
  onBack: () => void;
  onJumpToPaper: (paperId: string, blockId: string, vocabId: string) => void;
}

const levels: VocabLevel[] = ['new', 'learning', 'known'];

export function VocabPage({ initialPaperId = null, initialVocabId, navSeq, backToPaper, isActive, onBack, onJumpToPaper }: VocabPageProps) {
  const { t } = useI18n();
  const v = t.vocab;
  const backLabel = backToPaper ? v.backToPaper : t.reader.back;
  const input = useRef<HTMLInputElement>(null);
  const currentRow = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(initialVocabId);
  const [sort, setSort] = useState<'recent' | 'alpha'>('recent');
  const [hidden, setHidden] = useState(false);
  const [revealed, setRevealed] = useState('');
  const [action, setAction] = useState<{ kind: 'delete' | 'edit'; entry: VocabEntry } | null>(null);
  const [draft, setDraft] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [kind, setKind] = useState<VocabEntry['kind'] | ''>('');
  const [level, setLevel] = useState<VocabLevel | ''>('');
  const [records, setEntries] = useState<VocabEntry[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [papers, setPapers] = useState<Pick<Paper, 'id' | 'title'>[]>([]);
  const [q, setQ] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [paperId, setPaperId] = useState(initialPaperId ?? '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const reload = () => setRefresh(n => n + 1);
    window.addEventListener('lede-sync-applied', reload);
    return () => window.removeEventListener('lede-sync-applied', reload);
  }, []);

  useEffect(() => {
    setPaperId(initialPaperId ?? '');
    setLevel('');
    setKind('');
    setHidden(false);
    setLoading(true);
    setQ('');
    setCollectionId('');
    setSelected(initialVocabId);
    setRevealed('');
  }, [initialPaperId, initialVocabId, navSeq]);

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
          kind: kind || undefined,
          mastery: level || undefined,
          collection_id: collectionId || undefined,
          paper_id: paperId || undefined,
          q: q.trim() || undefined,
          sort,
        });
        if (cancelled) return;
        setEntries(res.items);
        setPapers(res.papers);
        setSelected(id => res.items.some(e => e.id === id) ? id : res.items[0]?.id);
        setError('');
      } catch (err) {
        if (!cancelled) setError(String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, q ? 120 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [level, kind, collectionId, paperId, q, sort, isActive, refresh, navSeq]);

  const exportUrl = (format: 'md' | 'csv') => {
    const qs = new URLSearchParams({ format, sort });
    if (kind) qs.set('kind', kind);
    if (level) qs.set('mastery', level);
    if (collectionId) qs.set('collection_id', collectionId);
    if (paperId) qs.set('paper_id', paperId);
    if (q.trim()) qs.set('q', q.trim());
    return `/api/vocab/export?${qs.toString()}`;
  };

  const groups = useMemo(() => groupContexts(records), [records]);
  const entries = useMemo(() => Array.from(groups.values(), items =>
    items.find(e => e.id === selected) ?? items[0]), [groups, selected]);
  const index = Math.max(0, entries.findIndex(e => e.id === selected));
  const current = entries[index];
  const contexts = current ? groups.get(termKey(current)) ?? [] : [];
  const filtered = Boolean(q.trim() || collectionId || paperId || level || kind);
  const clearFilters = () => {
    setKind(''); setQ(''); setCollectionId(''); setPaperId(''); setLevel(''); setSort('recent');
  };
  const setMastery = async (mastery: VocabLevel) => {
    if (!current || saving || current.mastery === mastery) return;
    setSaving(true);
    try {
      await api.updateMastery(current.id, mastery);
      setEntries(prev => prev.map(e => e.id === current.id ? { ...e, mastery } : e)
        .filter(e => !level || e.mastery === level));
      setError('');
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };
  const showMeaning = !hidden || revealed === current?.id;
  const choose = (id: string) => {
    setSelected(id);
    setRevealed('');
  };

  useEffect(() => {
    if (!isActive) return;
    const row = currentRow.current;
    if (!row) return;
    const reveal = () => row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    return () => observer.disconnect();
  }, [isActive, current?.id, index, sort]);

  useEffect(() => {
    if (!isActive || action) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing || document.querySelector('dialog[open]')) return;
      const el = event.target;
      if (!(el instanceof HTMLElement) || el.closest('select, textarea, [contenteditable]')) return;
      if (event.key === '/' && el.tagName !== 'INPUT') {
        event.preventDefault();
        input.current?.select();
        return;
      }
      if (el.tagName === 'INPUT' && el !== input.current) return;
      if (event.code === 'Space' && hidden && current && (el === document.body || el.closest('.vocab-rows'))) {
        event.preventDefault();
        if (!event.repeat) setRevealed(id => id === current.id ? '' : current.id);
        return;
      }
      if (current && el.tagName !== 'INPUT' && (event.key === '1' || event.key === '2' || event.key === '3')) {
        const nextLevel = levels[Number(event.key) - 1];
        if (nextLevel) {
          event.preventDefault();
          void setMastery(nextLevel);
        }
        return;
      }
      const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (direction && entries[index + direction]) {
        event.preventDefault();
        const focusList = el.closest('.vocab-rows');
        choose(entries[index + direction].id);
        if (focusList) requestAnimationFrame(() => currentRow.current?.focus({ preventScroll: true }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, entries, index, action, hidden, current]);

  const startAction = (kind: 'edit' | 'delete') => {
    setDraft(current.meaning);
    setActionError('');
    setAction({ kind, entry: current });
  };

  const submit = async () => {
    if (!action || saving) return;
    const { kind, entry } = action;
    setSaving(true);
    try {
      if (kind === 'delete') {
        await api.deleteVocab(entry.id);
        setEntries(prev => prev.filter(e => e.id !== entry.id));
        setSelected((contexts.find(c => c.id !== entry.id) ?? entries[index + 1] ?? entries[index - 1])?.id);
      } else {
        await api.updateMeaning(entry.id, draft.trim());
        setEntries(prev => prev.map(e => e.id === entry.id ? { ...e, meaning: draft.trim() } : e));
      }
      setAction(null);
      setRefresh(n => n + 1);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="lede-shell vocab">
      <header className="vocab-bar">
        <button onClick={onBack} title={backLabel} aria-label={backLabel}>
          <ArrowLeft size={16} /><span className="vocab-wide">{backLabel}</span>
        </button>
        <h1>{v.title}</h1>
        <span className="vocab-count" aria-live="polite">{entries.length} {v.countSuffix}
          {records.length > entries.length && <> · {records.length} {v.contexts}</>}
        </span>
        <div className="vocab-kinds" role="group" aria-label={v.title}>
          {(['', 'word', 'expression'] as const).map(key =>
            <button key={key} type="button" aria-pressed={kind === key} onClick={() => setKind(key)}>
              {key ? v[key] : v.allKinds}
            </button>)}
        </div>
        <button className="vocab-hide" aria-pressed={hidden} onClick={() => {
          if (!hidden) currentRow.current?.focus();
          setHidden(h => !h);
          setRevealed('');
        }} title={hidden ? v.showAll : v.hide}>
          {hidden ? <Eye size={16} /> : <EyeOff size={16} />}
          {hidden ? v.showAll : v.hide}
        </button>
        <div className="vocab-export" role="group" aria-label={v.export}>
          <Download size={14} />
          <a href={exportUrl('md')} download title={v.exportMd} aria-label={v.exportMd}>MD</a>
          <a href={exportUrl('csv')} download title={v.exportCsv} aria-label={v.exportCsv}>CSV</a>
        </div>
      </header>

      <div className="vocab-workspace">
        <div className="vocab-filters">
          <div className="vocab-search">
            <Search size={16} />
            <input ref={input} type="text" role="searchbox" value={q}
              aria-label={v.searchPlaceholder} placeholder={v.searchPlaceholder}
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') setQ(''); }} />
            {q ? <button aria-label={t.library.clearFilter} onClick={() => { setQ(''); input.current?.focus(); }}>
              <X size={14} />
            </button> : <kbd>/</kbd>}
          </div>
          <select aria-label={v.allCollections} value={collectionId} onChange={e => { setCollectionId(e.target.value); setPaperId(''); }}>
            <option value="">{v.allCollections}</option>
            {collections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select aria-label={v.allPapers} value={paperId} onChange={e => setPaperId(e.target.value)}>
            <option value="">{v.allPapers}</option>
            {paperId && !papers.some(p => p.id === paperId) && <option value={paperId}>{v.thisPaper}</option>}
            {papers.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
          <select aria-label={v.allLevels} value={level} onChange={e => setLevel(e.target.value as VocabLevel | '')}>
            <option value="">{v.allLevels}</option>
            {levels.map(key => <option key={key} value={key}>{v[key]}</option>)}
          </select>
          <select aria-label={v.order} value={sort} onChange={e => setSort(e.target.value === 'alpha' ? 'alpha' : 'recent')}>
            <option value="recent">{v.recent}</option>
            <option value="alpha">{v.alpha}</option>
          </select>
        </div>
        {error && <p role="alert" className="text-[var(--danger)]">
          {error} <button onClick={() => setRefresh(n => n + 1)}>{t.library.retry}</button>
        </p>}

        {!current ? (
          <div className="vocab-empty" role="status">
            <BookMarked size={30} strokeWidth={1.5} />
            {!error && <h2>{loading ? v.loading : filtered ? v.noMatches : v.noWords}</h2>}
            {!loading && (filtered
              ? <button onClick={clearFilters}>{t.library.clearFilter}</button>
              : <p>{v.empty}</p>)}
          </div>
        ) : (
          <div className="vocab-panes">
            <nav className="vocab-rows lede-scroll" aria-label={v.title}>
              {entries.map(entry => (
                <button key={entry.id} ref={current.id === entry.id ? currentRow : undefined}
                  aria-current={current.id === entry.id ? 'true' : undefined} onClick={() => choose(entry.id)}>
                  <span className="vocab-term">{entry.term}</span>
                  <i>{entry.kind === 'expression' ? <span className="vocab-phrase">{v.phrase}</span> : entry.pos} {(groups.get(termKey(entry))?.length ?? 0) > 1 &&
                    <span className="vocab-variants">×{groups.get(termKey(entry))!.length}</span>}</i>
                  {!hidden && <span className="vocab-line">{entry.meaning || entry.note || entry.source_sentence}</span>}
                  {hidden && !paperId && papers.length > 1 && <span className="vocab-line">{entry.paper_title}</span>}
                </button>
              ))}
            </nav>

            <article className="vocab-sheet">
              <div key={current.id} className="vocab-detail lede-scroll">
                <div className="vocab-title">
                  <h2 lang="en" data-kind={current.kind}>{current.term}</h2>
                  <button className="vocab-speak" title={t.reader.pronounce} aria-label={t.reader.pronounce}
                    onClick={() => speakEnglish(current.term)}><Volume2 size={19} /></button>
                </div>
                <div className="vocab-meta">
                  {current.kind === 'expression' && <span className="vocab-phrase">{v.phrase}</span>}
                  {current.phonetic && <span>{current.phonetic}</span>}
                  {current.pos && <i>{current.pos}</i>}
                  {current.lemma && current.lemma.toLowerCase() !== current.term.toLowerCase() && <span>{current.lemma}</span>}
                </div>

                <div className="vocab-meaning">
                  {showMeaning ? <>
                    {current.meaning && <p>{current.meaning}</p>}
                    <button title={current.meaning ? v.edit : v.addMeaning} aria-label={current.meaning ? v.edit : v.addMeaning} onClick={() => startAction('edit')}>
                      <PencilLine size={16} />{!current.meaning && v.addMeaning}
                    </button>
                  </> : <button className="vocab-primary" aria-label={v.reveal} aria-keyshortcuts="Space"
                    onClick={() => setRevealed(current.id)}>
                    <Eye size={16} />{v.reveal}<kbd className="vocab-wide">{v.space}</kbd>
                  </button>}
                </div>

                <div className="vocab-levels" role="group" aria-label={v.mastery}>
                  {levels.map((key, idx) => <button key={key} disabled={saving} aria-pressed={current.mastery === key}
                    title={`${v[key]} (${idx + 1})`}
                    onClick={() => void setMastery(key)}>{v[key]}<kbd className="vocab-level-key">{idx + 1}</kbd></button>)}
                </div>
                {showMeaning && <VocabNote entry={current} onSaved={(id, note) => {
                  setEntries(prev => prev.map(e => e.id === id ? { ...e, note } : e));
                  if (q) setRefresh(n => n + 1);
                }} />}
                <h3>{v.origin}</h3>
                <button className="vocab-source" onClick={() => onJumpToPaper(current.paper_id, current.block_id, current.id)}>
                  {current.source_sentence && <span className="vocab-sentence" lang="en">
                    {contextParts(current.source_sentence, current.term, current.lemma).map((part, i) =>
                      i % 2 ? <mark key={i}>{part}</mark> : part)}
                  </span>}
                  <span className="vocab-citation">
                    <FileText size={15} />
                    <span>{current.paper_title}
                      {(current.paper_venue_short || current.paper_year) && <small>
                        {[current.paper_venue_short, current.paper_year].filter(Boolean).join(' · ')}
                      </small>}
                    </span>
                    <span>{v.jumpBack}<ArrowUpRight size={14} /></span>
                  </span>
                </button>
                {contexts.length > 1 && <>
                  <h3>{v.otherContexts} · {contexts.length - 1}</h3>
                  {contexts.filter(e => e.id !== current.id).map(e => (
                    <div key={e.id} className="vocab-alternate">
                      <button title={v.chooseContext} onClick={() => choose(e.id)}>
                        <span className="vocab-sentence" lang="en">
                          {contextParts(e.source_sentence || e.term, e.term, e.lemma).map((part, i) =>
                            i % 2 ? <mark key={i}>{part}</mark> : part)}
                        </span>
                        {showMeaning && <span>{e.meaning || e.note}</span>}
                        <small>{e.paper_title} · {v[e.mastery]}</small>
                      </button>
                      <button className="vocab-jump" title={v.jumpBack} aria-label={v.jumpBack}
                        onClick={() => onJumpToPaper(e.paper_id, e.block_id, e.id)}><ArrowUpRight size={16} /></button>
                    </div>
                  ))}
                </>}
                {(paperId || collectionId || level) && <button className="vocab-across"
                  onClick={() => { clearFilters(); setQ(current.lemma || current.term); }}>{v.allContexts}</button>}
              </div>
              <footer>
                <button title={v.remove} aria-label={v.remove} className="vocab-remove" onClick={() => startAction('delete')}>
                  <Trash2 size={16} />
                </button>
                <span className="vocab-wide">{v.shortcut}</span>
                <button title={v.prev} aria-label={v.prev} disabled={index === 0}
                  onClick={() => choose(entries[index - 1].id)}><ChevronLeft size={17} /></button>
                <span className="vocab-index">{index + 1} / {entries.length}</span>
                <button title={v.next} aria-label={v.next} disabled={index + 1 >= entries.length}
                  onClick={() => choose(entries[index + 1].id)}><ChevronRight size={17} /></button>
              </footer>
            </article>
          </div>
        )}
      </div>

      {action && <ModalDialog open locked={saving} title={action.kind === 'edit' ? v.edit : v.remove}
        onClose={() => setAction(null)}
        footer={<>
          <button disabled={saving} onClick={() => setAction(null)}>{t.reader.cancel}</button>
          <button disabled={saving || (action.kind === 'edit' && !draft.trim())}
            className={action.kind === 'edit' ? 'vocab-primary' : 'vocab-danger'} onClick={submit}>
            {action.kind === 'edit' ? t.meta.save : t.reader.removeVocab}
          </button>
        </>}>
        <strong className="vocab-modal-term">{action.entry.term}</strong>
        {action.kind === 'edit' ? <textarea autoFocus rows={4} maxLength={1800}
          aria-label={v.edit} value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && draft.trim()) void submit(); }} />
          : <p>{v.removeHint}</p>}
        {actionError && <p role="alert" className="text-[var(--danger)]">{actionError}</p>}
      </ModalDialog>}
    </div>
  );
}
