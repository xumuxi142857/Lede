import { useEffect, useRef, useState, type DragEvent } from 'react';
import { FileText, FolderPlus, Info, Loader2, Trash2, Upload } from 'lucide-react';
import { api } from '../../api/client';
import type { Collection, ModelStatus } from '../../api/types';
import { useI18n } from '../../i18n';
import { splitUpload, type DroppedBatch, type RetryDuplicate } from '../library/libraryState';
import { DEFAULT_METADATA_OPTIONS, MetadataChoices } from '../library/MetadataChoices';
import { ModalDialog } from '../ui/ModalDialog';
import { ZoteroPicker } from './ZoteroPicker';

interface ImportModalProps {
  onClose: () => void;
  collections: Collection[];
  onCollectionCreated: (item: Collection) => void;
  defaultCollectionId: string | null;
  modelStatus: ModelStatus | null;
  onImported: (count: number) => void;
  onOpenPaper: (paperId: string, title: string, openPdf: boolean) => void;
  droppedBatch?: DroppedBatch;
}

function buildIndentedOptions(collections: Collection[]) {
  const byParent = new Map<string | null, Collection[]>();
  for (const c of collections) {
    const list = byParent.get(c.parent_id) ?? [];
    list.push(c);
    byParent.set(c.parent_id, list);
  }
  const out: Array<{ id: string; label: string }> = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const c of byParent.get(parentId) ?? []) {
      out.push({ id: c.id, label: (depth ? '　'.repeat(depth) + '└ ' : '') + c.name });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function ImportModal({
  onClose, collections, onCollectionCreated, defaultCollectionId, modelStatus, onImported, onOpenPaper, droppedBatch,
}: ImportModalProps) {
  const { t, lang } = useI18n();
  const zh = lang === 'zh';
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [initial] = useState(() => droppedBatch?.result ? splitUpload(droppedBatch.files, droppedBatch.result, zh) : undefined);
  const [files, setFiles] = useState(initial?.failed ?? droppedBatch?.files ?? []);
  const [arxivText, setArxivText] = useState('');
  const [mode, setMode] = useState<'pdf' | 'arxiv'>('pdf');
  const [collectionId, setCollectionId] = useState((droppedBatch ? droppedBatch.collectionId : defaultCollectionId) ?? '');
  const [newName, setNewName] = useState<string | null>(null);
  const [parentId, setParentId] = useState('');
  const [creating, setCreating] = useState(false);
  const [collectionError, setCollectionError] = useState('');
  const createCollection = async () => {
    const name = newName?.trim();
    if (creating || !name) return;
    const parent = parentId || null;
    const existing = collections.find(c => c.parent_id === parent && c.name.toLowerCase() === name.toLowerCase());
    setCreating(true);
    try {
      const item = existing ?? await api.createCollection(name, parent);
      if (!existing) onCollectionCreated(item);
      setCollectionId(item.id);
      setNewName(null);
    } catch (err) {
      setCollectionError(String(err));
    } finally {
      setCreating(false);
    }
  };
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState(initial?.messages ?? []);
  const [accepted, setAccepted] = useState(initial?.accepted ?? 0);
  const [options, setOptions] = useState(DEFAULT_METADATA_OPTIONS);
  const [defaultOptions, setDefaultOptions] = useState(DEFAULT_METADATA_OPTIONS);
  const zoteroMetaMap = useRef(new WeakMap<File, Record<string, unknown>>());
  const [duplicates, setDuplicates] = useState<RetryDuplicate[]>(initial?.duplicates ?? []);
  const report = useRef<HTMLDivElement>(null);
  const visible = useRef(true);
  useEffect(() => {
    visible.current = true;
    api.getSettings().then((s) => {
      if (!visible.current || !s.metadata) return;
      const next = {
        online_metadata: s.metadata.auto_online_metadata,
        llm_metadata: s.metadata.auto_llm_metadata,
      };
      setDefaultOptions(next);
      setOptions(next);
    }).catch(() => {});
    return () => { visible.current = false; };
  }, []);
  useEffect(() => {
    if (!busy && (errors.length || duplicates.length)) report.current?.scrollIntoView({ block: 'center' });
  }, [busy, errors, duplicates]);
  const arxivIds = arxivText.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean);
  const count = mode === 'pdf' ? files.length : arxivIds.length;
  const pendingOther = mode === 'pdf' ? arxivIds.length : files.length;
  const accept = (n: number) => {
    if (!n) return;
    setAccepted((prev) => prev + n);
    onImported(n);
  };
  const appendFiles = (incoming: FileList) => {
    const pdfs = Array.from(incoming).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (!pdfs.length || busy) return;
    setFiles((prev) => [...prev, ...pdfs]);
    setErrors([]);
  };
  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    appendFiles(event.dataTransfer.files);
  };

  const handleSubmit = async () => {
    if (!count || busy) return;
    if (mode === 'arxiv' && count > 20) {
      setErrors([zh ? '每次最多导入 20 个 arXiv 编号。' : 'Import up to 20 arXiv IDs at a time.']);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      let newDuplicates: RetryDuplicate[];
      let messages: string[];
      if (mode === 'pdf') {
        const carried = files.map((f) => zoteroMetaMap.current.get(f) ?? null);
        const result = await api.uploadPdfs(files, collectionId || null, false, options, carried);
        const batch = splitUpload(files, result, zh);
        accept(batch.accepted);
        messages = batch.messages;
        newDuplicates = batch.duplicates;
        setFiles(batch.failed);
      } else {
        const result = await api.importArxiv({ items: arxivIds, collection_id: collectionId || null, ...options });
        accept(result.items.length);
        messages = result.errors.map((e) => e.input + ' · ' +
          (zh && e.message === 'Invalid arXiv ID or URL.' ? 'arXiv 编号或链接无效' : e.message));
        newDuplicates = result.duplicates.map((d) => ({ ...d, retryArxiv: d.arxiv_id || d.filename }));
        setArxivText(result.errors.map((e) => e.input).join('\n'));
      }
      setErrors(messages);
      setDuplicates((prev) => [...prev, ...newDuplicates]);
      if (visible.current && !messages.length && !newDuplicates.length && !duplicates.length && !pendingOther) onClose();
    } catch (err) {
      setErrors([err instanceof Error ? err.message : String(err)]);
    } finally {
      setOptions(defaultOptions);
      setBusy(false);
    }
  };

  const resolveDuplicate = async (dup: RetryDuplicate, linkExisting = false) => {
    if (busy) return;
    setBusy(true);
    try {
      if (linkExisting && collectionId) {
        await api.addPaperToCollection(collectionId, dup.existing_paper.id);
        onImported(0);
      } else {
        const result = dup.retryFile
          ? await api.uploadPdfs([dup.retryFile], collectionId || null, true, options)
          : await api.importArxiv({
              items: [dup.retryArxiv || dup.filename],
              collection_id: collectionId || null,
              force: true,
              ...options,
            });
        if (result.errors.length) throw new Error(result.errors[0].message);
        accept(result.items.length);
      }
      setDuplicates((prev) => prev.filter((item) => item !== dup));
      if (visible.current && duplicates.length === 1 && !files.length && !arxivIds.length) onClose();
    } catch (err) {
      setErrors((prev) => [...prev, dup.filename + ' · ' + String(err)]);
    } finally {
      setOptions(defaultOptions);
      setBusy(false);
    }
  };

  const outcome = Boolean(accepted || errors.length || duplicates.length);
  return (
    <ModalDialog
      open locked={creating}
      onClose={onClose}
      title={t.importModal.title}
      footer={
        <>
          <button type="button" disabled={creating} onClick={onClose}
            className="rounded-lg px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]">
            {outcome || busy ? t.settings.close : t.reader.cancel}
          </button>
          <button type="button" disabled={!count || busy || newName !== null} onClick={handleSubmit}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? t.importModal.uploading : mode === 'arxiv' ? t.importModal.arxivFetch : t.importModal.start}
            {count > 0 && !busy && ' (' + count + ')'}
          </button>
        </>
      }
    >
      <fieldset className="min-w-0 space-y-3.5" disabled={busy || creating}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDrop={(e) => {
          if (!busy) setMode('pdf');
          handleDrop(e);
        }}>
        <div className="flex gap-1 rounded-lg bg-[var(--surface-subtle)] p-1">
          {(['pdf', 'arxiv'] as const).map((source) => (
            <button key={source} type="button"
              aria-pressed={mode === source}
              onClick={() => { setMode(source); setOptions(defaultOptions); }}
              className={'flex-1 rounded-md py-1.5 text-[13px] font-medium ' + (mode === source
                ? 'bg-[var(--elevated)] text-[var(--accent)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]')}>
              {source === 'pdf' ? (zh ? '本地 PDF' : 'Local PDF') : 'arXiv'}
              {mode !== source && pendingOther > 0 && ' (' + pendingOther + ')'}
            </button>
          ))}
        </div>
        {mode === 'pdf' ? (
          <>
            <button type="button"
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => inputRef.current?.click()}
              className={'flex w-full flex-col items-center rounded-xl border border-dashed px-4 py-4 text-center ' +
                (dragging ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-strong)] hover:bg-[var(--surface-subtle)]')}>
              <span className="inline-flex items-center gap-2 text-[14px] font-medium">
                <Upload className="h-4 w-4 text-[var(--accent)]" />
                {t.importModal.dropTitle}{zh ? '，或' : ' or'}
                <span className="text-[var(--accent)]">{t.importModal.chooseFiles}</span>
              </span>
              <span className="mt-1 text-[12px] text-[var(--ink-muted)]">
                {t.importModal.dropSub}
              </span>
            </button>
            <input ref={inputRef} type="file" accept=".pdf,application/pdf" multiple className="hidden"
              onChange={(e) => { if (e.target.files) appendFiles(e.target.files); e.target.value = ''; }} />
            {files.length > 0 && (
              <ul className="lede-scroll max-h-28 overflow-y-auto">
                {files.map((file, idx) => (
                  <li key={idx} className="flex items-center gap-2 py-1 text-[12.5px]">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="flex-1 truncate">{file.name}</span>
                    <span className="text-[11px] text-[var(--ink-muted)]">{(file.size / 1048576).toFixed(1)} MB</span>
                    <button type="button" aria-label={t.nav.delete + ' ' + file.name}
                      onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--danger)]">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <ZoteroPicker onPick={(file, meta) => {
              if (meta) zoteroMetaMap.current.set(file, meta);
              setFiles((existing) => [...existing, file]);
            }} />
          </>
        ) : (
          <label className="block text-[12px] text-[var(--ink-secondary)]">
            {t.importModal.arxivLabel}
            <textarea value={arxivText} rows={3} onChange={(e) => setArxivText(e.target.value)}
              placeholder={t.importModal.arxivPlaceholder}
              className="mt-1 block w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]" />
          </label>
        )}
        {newName === null ? (
          <div className="flex items-center gap-2 text-[12.5px]">
            <label className="flex min-w-0 flex-1 items-center gap-2 text-[var(--ink-secondary)]">
              {t.importModal.targetCollection}
              <select value={collectionId} onChange={e => setCollectionId(e.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[13px] text-[var(--ink)]">
                <option value="">{t.importModal.noneCollection}</option>
                {buildIndentedOptions(collections).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </label>
            <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[var(--accent)] hover:bg-[var(--accent-soft)]"
              onClick={() => { setParentId(''); setCollectionError(''); setNewName(''); }}>
              <FolderPlus size={15} />{t.nav.newCollection}
            </button>
          </div>
        ) : (
          <form className="space-y-2 rounded-xl bg-[var(--surface-subtle)] p-3 text-[13px]"
            onSubmit={e => { e.preventDefault(); void createCollection(); }}
            onKeyDown={e => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                e.preventDefault(); e.stopPropagation(); setNewName(null);
              }
            }}>
            <div className="flex items-center gap-2">
              <FolderPlus size={16} className="text-[var(--accent)]" />
              <input autoFocus required maxLength={120} aria-label={t.nav.newCollection} value={newName}
                placeholder={zh ? '专栏名称' : 'Collection name'} onChange={e => setNewName(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select value={parentId} aria-label={zh ? '上级专栏' : 'Parent collection'}
                className="min-w-0 flex-1 rounded-md bg-[var(--surface)] px-2 py-1.5"
                onChange={e => setParentId(e.target.value)}>
                <option value="">{zh ? '顶层专栏' : 'Top level'}</option>
                {buildIndentedOptions(collections).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <button type="button" className="px-2" onClick={() => setNewName(null)}>{t.reader.cancel}</button>
              <button type="submit" disabled={!newName.trim()} className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[var(--accent-contrast)] disabled:opacity-50">
                {zh ? '创建并选中' : 'Create and select'}
              </button>
            </div>
            {collectionError && <p role="alert" className="text-[var(--danger)]">{collectionError}</p>}
          </form>
        )}
        <MetadataChoices
          options={options}
          onChange={setOptions}
          disabled={busy}
          onSaveAsDefault={(next) => {
            setDefaultOptions(next);
            void api.updateSettings({
              auto_online_metadata: next.online_metadata,
              auto_llm_metadata: next.llm_metadata,
            }).catch(() => {});
          }}
        />

        {modelStatus && modelStatus.state !== 'ready' && (
          <div className="flex items-start gap-2 rounded-lg bg-[var(--surface-subtle)] p-3 text-[12px] text-[var(--ink-muted)]">
            <Info className="h-3.5 w-3.5 shrink-0" />
            <span>{t.importModal.modelNotice}</span>
          </div>
        )}
        {outcome && (
          <div ref={report} role="status" className="border-t border-[var(--border)] pt-3 text-[12.5px] text-[var(--ink-secondary)]">
            {zh
              ? '已导入 ' + accepted + ' 篇 · 重复 ' + duplicates.length + ' 篇 · 失败 ' + errors.length + ' 项'
              : 'Imported ' + accepted + ' · Duplicates ' + duplicates.length + ' · Failed ' + errors.length}
          </div>
        )}
        {errors.length > 0 && (
          <ul role="alert" className="lede-scroll max-h-28 overflow-y-auto rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-[12px] text-[var(--danger)]">
            {errors.map((message, i) => <li key={i} className="break-words">{message}</li>)}
          </ul>
        )}
        {duplicates.length > 0 && (
          <div className="space-y-2 rounded-lg border border-[var(--border)] p-3 text-[12.5px]">
            <div className="font-medium text-[var(--ink)]">{t.library.duplicateTitle}</div>
            {duplicates.map((dup, idx) => (
              <div key={idx} className="space-y-1.5 border-t border-[var(--border)] pt-2">
                <div className="truncate font-medium text-[var(--ink)]">{dup.existing_paper.title}</div>
                <div className="break-words text-[11.5px] text-[var(--ink-muted)]">
                  {dup.reason === 'arxiv'
                    ? (zh ? '相同 arXiv 版本' : 'Same arXiv version')
                    : (zh ? 'PDF 文件内容相同' : 'Identical PDF')}
                  {' · '}{dup.arxiv_id || dup.filename}
                  {dup.existing_paper.arxiv_id && dup.arxiv_id !== dup.existing_paper.arxiv_id &&
                    (zh ? ' · 已有 ' : ' · Existing ') + dup.existing_paper.arxiv_id}
                </div>
                <div className="flex flex-wrap gap-1.5 text-[12px]">
                  <button type="button" onClick={() => {
                    onClose();
                    onOpenPaper(dup.existing_paper.id, dup.existing_paper.title, dup.existing_paper.parse_status !== 'ready');
                  }} className="rounded-md bg-[var(--accent)] px-2 py-1 text-[var(--accent-contrast)]">
                    {t.library.openExisting}
                  </button>
                  {collectionId && !dup.existing_paper.collection_ids.includes(collectionId) && (
                    <button type="button" disabled={newName !== null} onClick={() => resolveDuplicate(dup, true)}
                      className="rounded-md border border-[var(--border)] px-2 py-1 text-[var(--accent)]">
                      {zh ? '把已有论文加入专栏' : 'Add existing paper to collection'}
                    </button>
                  )}
                  <button type="button" disabled={newName !== null} onClick={() => resolveDuplicate(dup)}
                    className="rounded-md border border-[var(--border)] px-2 py-1 text-[var(--ink-secondary)]">
                    {t.library.importCopy}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </fieldset>
    </ModalDialog>
  );
}
