import { useEffect, useRef, useState, type DragEvent } from 'react';
import { FileText, Info, Link2, Loader2, Trash2, Upload } from 'lucide-react';
import { api } from '../../api/client';
import type { Collection, DuplicateUpload, ModelStatus } from '../../api/types';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ui/ModalDialog';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  collections: Collection[];
  defaultCollectionId: string | null;
  modelStatus: ModelStatus | null;
  onImported: () => void;
  onOpenPaper: (paperId: string, title?: string) => void;
  initialFiles?: File[];
}

function buildIndentedOptions(collections: Collection[]): Array<{ id: string; label: string }> {
  const byParent = new Map<string | null, Collection[]>();
  for (const c of collections) {
    const key = c.parent_id ?? null;
    const list = byParent.get(key) ?? [];
    list.push(c);
    byParent.set(key, list);
  }
  const out: Array<{ id: string; label: string }> = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const c of byParent.get(parentId) ?? []) {
      const prefix = depth > 0 ? `${'　'.repeat(depth)}└ ` : '';
      out.push({ id: c.id, label: `${prefix}${c.name}` });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export function ImportModal({
  open,
  onClose,
  collections,
  defaultCollectionId,
  modelStatus,
  onImported,
  onOpenPaper,
  initialFiles,
}: ImportModalProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [arxivText, setArxivText] = useState('');
  const [collectionId, setCollectionId] = useState<string>(defaultCollectionId ?? '');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fetchingArxiv, setFetchingArxiv] = useState(false);
  const [error, setError] = useState('');
  const [duplicates, setDuplicates] = useState<
    Array<DuplicateUpload & { retryFile?: File; retryArxiv?: string }>
  >([]);

  useEffect(() => {
    if (open) {
      setCollectionId(defaultCollectionId ?? '');
      setFiles(initialFiles && initialFiles.length > 0 ? initialFiles : []);
      setArxivText('');
      setError('');
      setDuplicates([]);
    }
  }, [open, defaultCollectionId, initialFiles]);

  const appendFiles = (incoming: FileList | File[]) => {
    const pdfs = Array.from(incoming).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (pdfs.length === 0) return;
    setFiles((prev) => {
      const seen = new Set(prev.map((p) => `${p.name}:${p.size}`));
      return [...prev, ...pdfs.filter((p) => !seen.has(`${p.name}:${p.size}`))];
    });
    setError('');
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    appendFiles(e.dataTransfer.files);
  };

  const handleSubmit = async () => {
    if (files.length === 0 || uploading) return;
    setUploading(true);
    setError('');
    try {
      const res = await api.uploadPdfs(files, collectionId || null, false);
      if (res.items.length > 0) onImported();
      const dups = res.duplicates ?? [];
      if (dups.length > 0) {
        const byName = new Map(files.map((f) => [f.name, f]));
        setDuplicates(dups.map((d) => ({ ...d, retryFile: byName.get(d.filename) })));
        setFiles([]);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleImportArxiv = async () => {
    const lines = arxivText
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0 || fetchingArxiv) return;
    setFetchingArxiv(true);
    setError('');
    try {
      const res = await api.importArxiv({
        items: lines,
        collection_id: collectionId || null,
        force: false,
      });
      if (res.items.length > 0) onImported();
      if (res.errors.length > 0) {
        setError(res.errors.map((e) => `${e.input}: ${e.message}`).join(' · '));
      }
      if (res.duplicates.length > 0) {
        setDuplicates(
          res.duplicates.map((d) => ({ ...d, retryArxiv: d.arxiv_id || d.filename })),
        );
        setArxivText('');
      } else if (res.errors.length === 0) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'arXiv import failed');
    } finally {
      setFetchingArxiv(false);
    }
  };

  const handleForceDuplicate = async (
    dup: DuplicateUpload & { retryFile?: File; retryArxiv?: string },
  ) => {
    setError('');
    try {
      if (dup.retryFile) {
        await api.uploadPdfs([dup.retryFile], collectionId || null, true);
      } else if (dup.retryArxiv) {
        await api.importArxiv({
          items: [dup.retryArxiv],
          collection_id: collectionId || null,
          force: true,
        });
      }
      onImported();
      setDuplicates((prev) => {
        const next = prev.filter((item) => item !== dup);
        if (next.length === 0) onClose();
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    }
  };

  const options = buildIndentedOptions(collections);
  const arxivLines = arxivText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t.importModal.title}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3.5 py-2 text-[13px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
          >
            {t.reader.cancel}
          </button>
          <button
            type="button"
            disabled={files.length === 0 || uploading}
            onClick={handleSubmit}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-45"
          >
            {uploading ? t.importModal.uploading : `${t.importModal.start}${files.length > 0 ? ` (${files.length})` : ''}`}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-7 text-center transition-colors ${
            dragging
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-strong)] bg-[var(--surface-subtle)] hover:border-[var(--accent)]'
          }`}
        >
          <div className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--elevated)] text-[var(--accent)] shadow-[var(--shadow-sm)]">
            <Upload className="h-4.5 w-4.5" />
          </div>
          <p className="text-[14px] font-medium text-[var(--ink)]">{t.importModal.dropTitle}</p>
          <p className="mt-1 text-[12px] text-[var(--ink-muted)]">{t.importModal.dropSub}</p>
          <span className="mt-3 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink)]">
            {t.importModal.chooseFiles}
          </span>
          <input
            ref={inputRef}
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) appendFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {files.length > 0 && (
          <ul className="max-h-36 space-y-1.5 overflow-y-auto">
            {files.map((f, idx) => (
              <li
                key={`${f.name}-${idx}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12.5px]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span className="truncate">{f.name}</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--ink-faint)]">
                    {(f.size / (1024 * 1024)).toFixed(1)} MB
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* arXiv link / ID import */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-3">
          <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-secondary)]">
            <Link2 className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{t.importModal.arxivLabel}</span>
          </div>
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={arxivText}
              onChange={(e) => setArxivText(e.target.value)}
              placeholder={t.importModal.arxivPlaceholder}
              className="min-w-0 flex-1 resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
              style={{ fontFamily: 'var(--font-mono)' }}
            />
            <button
              type="button"
              disabled={arxivLines.length === 0 || fetchingArxiv}
              onClick={handleImportArxiv}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] px-3 text-[12.5px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)] disabled:opacity-45"
            >
              {fetchingArxiv && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {fetchingArxiv ? t.importModal.arxivFetching : t.importModal.arxivFetch}
            </button>
          </div>
        </div>

        {/* Target collection */}
        <label className="block">
          <span className="mb-1.5 block text-[12px] font-medium text-[var(--ink-secondary)]">
            {t.importModal.targetCollection}
          </span>
          <select
            value={collectionId}
            onChange={(e) => setCollectionId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]"
          >
            <option value="">{t.importModal.noneCollection}</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        {duplicates.length > 0 && (
          <div className="space-y-2 rounded-xl border border-[var(--warn)]/40 bg-[var(--warn-soft)] p-3 text-[12.5px]">
            <div className="font-medium text-[var(--ink)]">{t.library.duplicateTitle}</div>
            <p className="text-[12px] text-[var(--ink-secondary)]">{t.library.duplicateDesc}</p>
            <div className="space-y-1.5">
              {duplicates.map((dup, idx) => (
                <div
                  key={`${dup.filename}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--ink)]">{dup.existing_paper.title}</div>
                    <div className="truncate text-[11px] text-[var(--ink-faint)]">{dup.filename}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenPaper(dup.existing_paper.id, dup.existing_paper.title);
                      }}
                      className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]"
                    >
                      {t.library.openExisting}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleForceDuplicate(dup)}
                      className="rounded-md border border-[var(--border-strong)] bg-[var(--elevated)] px-2.5 py-1 text-[11.5px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
                    >
                      {t.library.importCopy}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {modelStatus && modelStatus.state !== 'ready' && (
          <div className="flex items-start gap-2 rounded-lg bg-[var(--surface-subtle)] px-3 py-2 text-[12px] text-[var(--ink-muted)]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span>{t.importModal.modelNotice}</span>
          </div>
        )}

        {error && (
          <p className="rounded-lg bg-[var(--danger-soft)] px-3 py-2 text-[12.5px] text-[var(--danger)]">{error}</p>
        )}
      </div>
    </ModalDialog>
  );
}
