import { useMemo } from 'react';
import { BookText, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { RichNoteEditor, type NoteTemplateItem } from '../notes/RichNoteEditor';
import { useNoteDraft } from '../notes/useNoteDraft';

interface CollectionNoteCardProps {
  collectionId: string;
  collectionName: string;
  initialNote: string;
  onSaveNote: (collectionId: string, noteMd: string) => Promise<void>;
  onClose: () => void;
}

export function CollectionNoteCard({
  collectionId,
  collectionName,
  initialNote,
  onSaveNote,
  onClose,
}: CollectionNoteCardProps) {
  const { t } = useI18n();
  const draft = useNoteDraft('collection.' + collectionId, initialNote, (value) => onSaveNote(collectionId, value));

  const templates = useMemo<NoteTemplateItem[]>(
    () => [
      {
        id: 'topic-survey',
        label: t.library.collectionTplLabel,
        desc: t.library.collectionTplDesc,
        markdown: t.library.collectionTplBody,
      },
    ],
    [t],
  );

  return (
    <div className="mb-5">
      <div className="mb-1.5 flex items-center justify-between px-1">
        <div className="flex min-w-0 items-center gap-2 text-[12.5px] font-medium text-[var(--ink)]">
          <BookText className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span className="truncate">
            {t.library.collectionNote} · {collectionName}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close topic note"
          className="rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <RichNoteEditor
        key={collectionId}
        draft={draft}
        compact
        placeholder={t.library.collectionNotePlaceholder}
        templates={templates}
      />
    </div>
  );
}
