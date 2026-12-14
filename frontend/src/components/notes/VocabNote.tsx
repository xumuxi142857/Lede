import { useState } from 'react';
import { NotebookPen } from 'lucide-react';
import { api } from '../../api/client';
import type { VocabEntry } from '../../api/types';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ui/ModalDialog';

export function VocabNote({ entry, onSaved }: {
  entry: VocabEntry;
  onSaved: (id: string, note: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (draft === null || saving) return;
    const note = draft.trim();
    setSaving(true);
    try {
      await api.updateVocabNote(entry.id, note);
      onSaved(entry.id, note);
      setDraft(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="lede-entry-note">
      <button type="button" onClick={() => { setDraft(entry.note); setError(''); }}>
        <NotebookPen size={14} />{entry.note ? t.vocab.note : t.vocab.addNote}
      </button>
      {entry.note && <p>{entry.note}</p>}
      {draft !== null && (
        <ModalDialog open title={t.vocab.note} onClose={() => setDraft(null)}
          locked={saving || draft !== entry.note}
          footer={<>
            <button type="button" disabled={saving} className="px-3 py-1 text-[13px]" onClick={() => setDraft(null)}>
              {t.reader.cancel}
            </button>
            <button type="button" disabled={saving} onClick={save} className="lede-save-note">
              {t.meta.save}
            </button>
          </>}>
          <p lang="en" className="mb-1 text-xl font-semibold [overflow-wrap:anywhere]">{entry.term}</p>
          {entry.source_sentence !== entry.term && (
            <p lang="en" className="mb-3 text-sm leading-relaxed text-[var(--ink-secondary)]">{entry.source_sentence}</p>
          )}
          <textarea autoFocus rows={4} maxLength={4000} disabled={saving} value={draft}
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-3 text-sm text-[var(--ink)]"
            aria-label={t.vocab.note} placeholder={t.vocab.noteHint}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault(); void save();
              }
            }} />
          {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
        </ModalDialog>
      )}
    </div>
  );
}
