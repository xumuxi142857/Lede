import { useMemo, useState } from 'react';
import {
  Download,
  Maximize2,
  Minimize2,
  Pencil,
  Quote,
  Trash2,
  X,
} from 'lucide-react';
import type { ActiveCardField, CardField, Highlight, HighlightColor, Paper, PaperCard } from '../../api/types';
import { useI18n } from '../../i18n';
import { CARD_FIELD_META, CARD_FIELD_ORDER, cardFieldLabel } from '../knowledge/researchCardMeta';
import { MarkStyles } from './MarkStyles';
import { NoteEditor, type NoteQuickAction, type NoteTemplateItem } from '../notes/NoteEditor';
import type { NoteDraftState } from '../notes/useNoteDraft';
import { ResearchCardPanel } from './ResearchCardPanel';

export type NotesSidebarTab = 'card' | 'note' | 'highlights';

interface NotesSidebarProps {
  width: number;
  isWide?: boolean;
  onToggleWide?: () => void;
  paper: Paper;
  pageByBlock: Map<string, number>;
  draft: NoteDraftState;
  onExportMd: () => void;
  highlights: Highlight[];
  onJumpToBlock: (blockId: string) => void;
  onJumpToHighlight: (hl: Highlight) => void;
  onSaveCard: (patch: { one_liner?: string; card?: Partial<PaperCard> }) => Promise<void>;
  onSendCardToNote: () => void;
  onUpdateHighlight: (id: string, body: Partial<Pick<Highlight, 'color' | 'style' | 'comment' | 'card_field'>>) => Promise<boolean>;
  onDeleteHighlight: (id: string) => Promise<void>;
  onQuoteToNote?: (hl: Highlight) => void;
  onImportAllHighlights?: () => void;
  onClose: () => void;
  activeTab: NotesSidebarTab;
  onTabChange: (tab: NotesSidebarTab) => void;
}

const SWATCH_BAR: Record<HighlightColor, string> = {
  amber: 'var(--hl-amber-bar)',
  sage: 'var(--hl-sage-bar)',
  slate: 'var(--hl-slate-bar)',
  rose: 'var(--hl-rose-bar)',
};

export function NotesSidebar({
  width,
  isWide = false,
  onToggleWide,
  paper,
  pageByBlock,
  draft,
  onExportMd,
  highlights,
  onJumpToBlock,
  onJumpToHighlight,
  onSaveCard,
  onSendCardToNote,
  onUpdateHighlight,
  onDeleteHighlight,
  onQuoteToNote,
  onImportAllHighlights,
  onClose,
  activeTab,
  onTabChange,
}: NotesSidebarProps) {
  const { t, lang } = useI18n();
  const zh = lang === 'zh';
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState('');

  const cardEvidenceCount = useMemo(
    () => highlights.filter((h) => Boolean(h.card_field)).length,
    [highlights],
  );

  const templates = useMemo<NoteTemplateItem[]>(
    () => [
      {
        id: 'quick',
        label: t.reader.noteTplQuickLabel,
        desc: t.reader.noteTplQuickDesc,
        markdown: t.reader.noteTplQuickBody,
      },
      {
        id: 'exp',
        label: t.reader.noteTplExpLabel,
        desc: t.reader.noteTplExpDesc,
        markdown: t.reader.noteTplExpBody,
      },
      {
        id: 'todo',
        label: t.reader.noteTplTodoLabel,
        desc: t.reader.noteTplTodoDesc,
        markdown: t.reader.noteTplTodoBody,
      },
    ],
    [t],
  );

  const quickActions = useMemo<NoteQuickAction[]>(() => {
    if (!onImportAllHighlights || highlights.length === 0) return [];
    return [
      {
        id: 'import-highlights',
        label: `${t.reader.noteImportAllHighlights} (${highlights.length})`,
        desc: t.reader.noteImportAllDesc,
        onClick: onImportAllHighlights,
      },
    ];
  }, [highlights.length, onImportAllHighlights, t]);

  const saveEdit = async (id: string) => {
    if (await onUpdateHighlight(id, { comment: draftComment })) setEditingId(null);
  };

  return (
    <aside style={{ width }} className="lede-reader-notes flex h-full min-w-0 shrink-0 flex-col overflow-hidden bg-[var(--shell)]">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border)] px-3">
        <div
          role="tablist"
          aria-label={zh ? '精读侧栏视图' : 'Reading sidebar tabs'}
          className="flex items-stretch gap-1 overflow-x-auto text-[12px]"
        >
          {(
            [
              ['card', zh ? '科研卡片' : 'Card', cardEvidenceCount > 0 ? cardEvidenceCount : 0],
              ['note', t.reader.tabNote, 0],
              ['highlights', t.reader.tabHighlights, highlights.length],
            ] as const
          ).map(([tabId, label, badge]) => {
            const selected = activeTab === tabId;
            return (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onTabChange(tabId)}
                className={`relative shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 transition-colors ${
                  selected
                    ? 'font-semibold text-[var(--ink)] after:absolute after:inset-x-1.5 after:bottom-0 after:border-b-2 after:border-[var(--accent)] after:content-[""]'
                    : 'text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
                {badge > 0 ? ` (${badge})` : ''}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5">
          {onToggleWide && (
            <button
              type="button"
              onClick={onToggleWide}
              title={isWide ? t.reader.noteResetWidth : t.reader.noteExpandWidth}
              aria-label={isWide ? t.reader.noteResetWidth : t.reader.noteExpandWidth}
              className="rounded-md p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              {isWide ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close notes"
            className="rounded-md p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {activeTab === 'card' ? (
        <ResearchCardPanel
          paper={paper}
          highlights={highlights}
          pageByBlock={pageByBlock}
          onSaveCard={onSaveCard}
          onJumpToHighlight={onJumpToHighlight}
          onUnassignEvidence={(id) => onUpdateHighlight(id, { card_field: '' })}
          onSendToNote={onSendCardToNote}
          onExportMd={onExportMd}
        />
      ) : activeTab === 'note' ? (
        <div className="flex min-h-0 flex-1 flex-col p-3">
          <NoteEditor
            draft={draft}
            placeholder={t.reader.notePlaceholder}
            templates={templates}
            quickActions={quickActions}
            footerRight={
              <button
                type="button"
                onClick={onExportMd}
                title={t.reader.exportMd}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)] no-underline transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                <span>.md</span>
              </button>
            }
          />
        </div>
      ) : (
        <div className="lede-scroll flex-1 space-y-2.5 overflow-y-auto p-3.5">
          {highlights.length > 0 && onImportAllHighlights && (
            <button
              type="button"
              onClick={() => {
                onImportAllHighlights();
                onTabChange('note');
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-3 py-2 text-[12px] font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)]"
            >
              <Quote className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {t.reader.noteImportAllHighlights} ({highlights.length})
              </span>
            </button>
          )}
          {highlights.length === 0 ? (
            <p className="py-12 text-center text-[12.5px] leading-relaxed text-[var(--ink-faint)]">
              {t.reader.noHighlights}
            </p>
          ) : (
            highlights.map((hl) => (
              <div
                key={hl.id}
                className="group rounded-xl border border-[var(--border)] bg-[var(--elevated)] p-3 text-[12.5px] shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--border-strong)]"
              >
                <button
                  type="button"
                  onClick={() => onJumpToBlock(hl.block_id)}
                  className="block w-full border-l-[3px] pl-2.5 text-left leading-relaxed text-[var(--ink-secondary)]"
                  style={{ borderColor: SWATCH_BAR[hl.color], fontFamily: 'var(--font-reading-stix)' }}
                >
                  “{hl.quote}”
                </button>

                {editingId === hl.id ? (
                  <div className="mt-2.5 space-y-2">
                    <textarea
                      autoFocus
                      rows={2}
                      maxLength={4000}
                      value={draftComment}
                      onChange={(e) => setDraftComment(e.target.value)}
                      placeholder={t.reader.commentPlaceholder}
                      className="w-full rounded-lg border border-[var(--accent)] bg-[var(--surface)] p-2 text-[12.5px]"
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
                    <div className="mt-2 flex items-center gap-1.5 text-[11px]">
                      <span className="text-[var(--ink-faint)]">{zh ? '归入卡片' : 'Card'}</span>
                      <select
                        aria-label={zh ? '归入科研卡片维度' : 'Assign highlight to card field'}
                        value={hl.card_field || ''}
                        onChange={(e) => {
                          const next = e.target.value as CardField;
                          const colorPatch = next ? { color: CARD_FIELD_META[next as ActiveCardField].defaultColor } : {};
                          void onUpdateHighlight(hl.id, { card_field: next, ...colorPatch });
                        }}
                        className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[11px] text-[var(--ink-secondary)] focus:border-[var(--accent)] focus:outline-none"
                      >
                        <option value="">{zh ? '未归类' : 'Unfiled'}</option>
                        {CARD_FIELD_ORDER.map((f) => (
                          <option key={f} value={f}>{cardFieldLabel(f, lang)}</option>
                        ))}
                      </select>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 pt-1">
                      <MarkStyles value={hl.style} onSelect={style => onUpdateHighlight(hl.id, { style })} />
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
                      <div className="flex items-center gap-1 opacity-75 group-hover:opacity-100">
                        {onQuoteToNote && (
                          <button
                            type="button"
                            onClick={() => onQuoteToNote(hl)}
                            title={t.reader.quoteToNote}
                            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                          >
                            <Quote className="h-3 w-3" />
                          </button>
                        )}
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
