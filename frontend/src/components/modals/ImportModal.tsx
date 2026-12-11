import { useEffect, useRef, useState, type DragEvent } from 'react';
import { FileText, Info, Trash2, Upload } from 'lucide-react';
import { api } from '../../api/client';
import type { Collection, ModelStatus } from '../../api/types';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ui/ModalDialog';

interface ImportModalProps {
  open: boolean;
  onClose: () => void;
  collections: Collection[];
  defaultCollectionId: string | null;
  modelStatus: ModelStatus | null;
  onImported: () => void;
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
  initialFiles,
}: ImportModalProps) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [collectionId, setCollectionId] = useState<string>(defaultCollectionId ?? '');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setCollectionId(defaultCollectionId ?? '');
      setFiles(initialFiles && initialFiles.length > 0 ? initialFiles : []);
      setError('');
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
      await api.uploadPdfs(files, collectionId || null);
      onImported();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const options = buildIndentedOptions(collections);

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
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] transition-colors hover:bg-[var(--accent-hover)]"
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
          className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-9 text-center transition-colors ${
            dragging
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-strong)] bg-[var(--surface-subtle)] hover:border-[var(--accent)]'
          }`}
        >
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--elevated)] text-[var(--accent)] shadow-[var(--shadow-sm)]">
            <Upload className="h-5 w-5" />
          </div>
          <p className="text-[14px] font-medium text-[var(--ink)]">{t.importModal.dropTitle}</p>
          <p className="mt-1 text-[12px] text-[var(--ink-muted)]">{t.importModal.dropSub}</p>
          <span className="mt-3.5 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink)]">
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
          <ul className="max-h-40 space-y-1.5 overflow-y-auto">
            {files.map((f, idx) => (
              <li
                key={`${f.name}-${f.size}-${idx}`}
                className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span className="truncate text-[var(--ink)]">{f.name}</span>
                  <span className="shrink-0 text-[11.5px] text-[var(--ink-faint)]">
                    {(f.size / (1024 * 1024)).toFixed(1)} MB
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label="Remove"
                  className="ml-2 rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div>
          <label className="mb-1.5 block text-[12.5px] font-medium text-[var(--ink-secondary)]">
            {t.importModal.targetCollection}
          </label>
          <select
            value={collectionId}
            onChange={(e) => setCollectionId(e.target.value)}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[13px] text-[var(--ink)]"
          >
            <option value="">{t.importModal.noneCollection}</option>
            {options.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {modelStatus && modelStatus.state !== 'ready' && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-[12.5px] text-[var(--ink-secondary)]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" />
            <span>{t.importModal.modelNotice}</span>
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-[var(--danger-soft)] px-3.5 py-2 text-[12.5px] text-[var(--danger)]">
            {error}
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
