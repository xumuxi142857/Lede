import { useState } from 'react';
import { Pencil, Trash2, X } from 'lucide-react';
import type { Highlight, HighlightColor } from '../../api/types';
import { useI18n } from '../../i18n';
import { SafeMarkdown } from '../../utils/safeMarkdown';

interface NotesSidebarProps {
  width: number;
  noteMd: string;
  noteSaving: boolean;
  onNoteChange: (val: string) => void;
  highlights: Highlight[];
  onJumpToBlock: (blockId: string) => void;
  onUpdateHighlight: (id: string, body: { color?: HighlightColor; comment?: string }) => Promise<void>;
  onDeleteHighlight: (id: string) => Promise<void>;
  onClose: () => void;
  activeTab: 'note' | 'highlights';
  onTabChange: (tab: 'note' | 'highlights') => void;
}

const SWATCH_BAR: Record<HighlightColor, string> = {
  amber: 'var(--hl-amber-bar)',
  sage: 'var(--hl-sage-bar)',
  slate: 'var(--hl-slate-bar)',
  rose: 'var(--hl-rose-bar)',
};

export function NotesSidebar({
  width,
  noteMd,
  noteSaving,
  onNoteChange,
  highlights,
  onJumpToBlock,
  onUpdateHighlight,
  onDeleteHighlight,
  onClose,
  activeTab,
  onTabChange,
}: NotesSidebarProps) {
  const { t } = useI18n();
  const [previewMode, setPreviewMode] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState('');

  const saveEdit = async (id: string) => {
    await onUpdateHighlight(id, { comment: draftComment });
    setEditingId(null);
  };

  return (
    <aside style={{ width }} className="flex h-full shrink-0 flex-col bg-[var(--shell)]">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] px-3">
        <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5 text-[12px]">
          <button
            type="button"
            onClick={() => onTabChange('note')}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              activeTab === 'note'
                ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            {t.reader.tabNote}
          </button>
          <button
            type="button"
            onClick={() => onTabChange('highlights')}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              activeTab === 'highlights'
                ? 'bg-[var(--elevated)] text-[var(--ink)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
            }`}
          >
            {t.reader.tabHighlights}
            {highlights.length > 0 ? ` (${highlights.length})` : ''}
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close notes"
          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {activeTab === 'note' ? (
        <div className="flex min-h-0 flex-1 flex-col p-3.5">
          <div className="mb-2 flex items-center justify-between text-[11.5px]">
            <span className="text-[var(--ink-faint)]">{noteSaving ? t.reader.saving : noteMd ? t.meta.saved : ''}</span>
            <button
              type="button"
              onClick={() => setPreviewMode((p) => !p)}
              className="rounded-md px-2 py-0.5 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
            >
              {previewMode ? t.reader.noteEdit : t.reader.notePreview}
            </button>
          </div>
          {previewMode ? (
            <div className="lede-scroll flex-1 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              {noteMd.trim() ? (
                <SafeMarkdown source={noteMd} />
              ) : (
                <p className="text-[12.5px] text-[var(--ink-faint)]">{t.reader.notePlaceholder}</p>
              )}
            </div>
          ) : (
            <textarea
              value={noteMd}
              onChange={(e) => onNoteChange(e.target.value)}
              placeholder={t.reader.notePlaceholder}
              className="lede-scroll flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[13px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
            />
          )}
        </div>
      ) : (
        <div className="lede-scroll flex-1 space-y-2.5 overflow-y-auto p-3.5">
          {highlights.length === 0 ? (
            <p className="py-12 text-center text-[12.5px] leading-relaxed text-[var(--ink-faint)]">
              {t.reader.noHighlights}
            </p>
          ) : (
            highlights.map((hl) => (
              <div
                key={hl.id}
                className="group rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-[12.5px] transition-colors hover:border-[var(--border-strong)]"
              >
                <button
                  type="button"
                  onClick={() => onJumpToBlock(hl.block_id)}
                  className="block w-full border-l-[3px] pl-2.5 text-left leading-relaxed text-[var(--ink-secondary)]"
                  style={{ borderColor: SWATCH_BAR[hl.color], fontFamily: 'var(--font-reading-serif)' }}
                >
                  “{hl.quote}”
                </button>

                {editingId === hl.id ? (
                  <div className="mt-2.5 space-y-2">
                    <textarea
                      autoFocus
                      rows={2}
                      value={draftComment}
                      onChange={(e) => setDraftComment(e.target.value)}
                      placeholder={t.reader.commentPlaceholder}
                      className="w-full rounded-lg border border-[var(--accent)] bg-[var(--elevated)] p-2 text-[12.5px]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
                      >
                        {t.reader.cancel}
                      </button>
                      <button
                        type="button"
                        onClick={() => saveEdit(hl.id)}
                        className="rounded bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)]"
                      >
                        {t.reader.saveComment}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {hl.comment && (
                      <p className="mt-2 whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--ink)]">
                        {hl.comment}
                      </p>
                    )}
                    <div className="mt-2 flex items-center justify-between pt-1">
                      <div className="flex items-center gap-1.5">
                        {(['amber', 'sage', 'slate', 'rose'] as HighlightColor[]).map((c) => (
                          <button
                            key={c}
                            type="button"
                            aria-label={`Color ${c}`}
                            onClick={() => onUpdateHighlight(hl.id, { color: c })}
                            className={`h-3 w-3 rounded-full transition-transform ${
                              hl.color === c ? 'scale-125 ring-2 ring-[var(--border-strong)]' : 'opacity-65 hover:opacity-100'
                            }`}
                            style={{ backgroundColor: SWATCH_BAR[c] }}
                          />
                        ))}
                      </div>
                      <div className="flex items-center gap-1 opacity-70 group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(hl.id);
                            setDraftComment(hl.comment);
                          }}
                          title={t.reader.annotate}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteHighlight(hl.id)}
                          title={t.nav.delete}
                          className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </aside>
  );
}
