import { useEffect, useRef, useState } from 'react';
import { BookText, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { SafeMarkdown } from '../../utils/safeMarkdown';

interface CollectionNoteCardProps {
  collectionId: string;
  collectionName: string;
  initialNote: string;
  onSaveNote: (collectionId: string, noteMd: string) => Promise<void>;
  onClose: () => void;
}

type ViewMode = 'edit' | 'live' | 'preview';

export function CollectionNoteCard({
  collectionId,
  collectionName,
  initialNote,
  onSaveNote,
  onClose,
}: CollectionNoteCardProps) {
  const { t } = useI18n();
  const [note, setNote] = useState(initialNote);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<ViewMode>(() => (initialNote.trim() ? 'live' : 'live'));
  const timerRef = useRef<number | null>(null);
  const latestIdRef = useRef(collectionId);

  useEffect(() => {
    latestIdRef.current = collectionId;
    setNote(initialNote);
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, [collectionId, initialNote]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleChange = (next: string) => {
    setNote(next);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    const targetId = collectionId;
    timerRef.current = window.setTimeout(async () => {
      setSaving(true);
      try {
        await onSaveNote(targetId, next);
      } finally {
        if (latestIdRef.current === targetId) setSaving(false);
      }
    }, 650);
  };

  return (
    <div className="mb-5 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--elevated)] shadow-[var(--shadow-sm)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-[var(--ink)]">
          <BookText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="truncate">
            {t.library.collectionNote} · {collectionName}
          </span>
          <span className="text-[11px] font-normal text-[var(--ink-faint)]">
            {saving ? t.reader.saving : note.trim() ? t.meta.saved : 'Markdown'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[11px]">
            {(
              [
                ['edit', t.reader.noteEdit],
                ['live', t.reader.noteLive],
                ['preview', t.reader.notePreview],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                className={`rounded px-2 py-0.5 font-medium transition-colors ${
                  mode === id
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close topic note"
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className={`grid max-h-[280px] min-h-[150px] ${mode === 'live' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`}>
        {mode !== 'preview' && (
          <textarea
            value={note}
            onChange={(e) => handleChange(e.target.value)}
            placeholder={t.library.collectionNotePlaceholder}
            className={`lede-scroll min-h-[150px] max-h-[280px] w-full resize-none border-0 bg-transparent p-3.5 text-[13px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:outline-none ${
              mode === 'live' ? 'border-b border-[var(--border)] md:border-r md:border-b-0' : ''
            }`}
          />
        )}
        {mode !== 'edit' && (
          <div className="lede-scroll min-h-[150px] max-h-[280px] overflow-y-auto bg-[var(--surface)]/60 p-3.5">
            {note.trim() ? (
              <SafeMarkdown source={note} />
            ) : (
              <p className="text-[12.5px] text-[var(--ink-faint)]">{t.library.collectionNotePlaceholder}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
