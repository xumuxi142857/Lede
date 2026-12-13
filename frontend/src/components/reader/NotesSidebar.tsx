import { useRef, useState } from 'react';
import {
  Bold,
  Code,
  FilePlus2,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Pencil,
  Quote,
  Trash2,
  X,
} from 'lucide-react';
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
  onQuoteToNote?: (hl: Highlight) => void;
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

type NoteViewMode = 'edit' | 'live' | 'preview';

export function NotesSidebar({
  width,
  noteMd,
  noteSaving,
  onNoteChange,
  highlights,
  onJumpToBlock,
  onUpdateHighlight,
  onDeleteHighlight,
  onQuoteToNote,
  onClose,
  activeTab,
  onTabChange,
}: NotesSidebarProps) {
  const { t } = useI18n();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [viewMode, setViewMode] = useState<NoteViewMode>(() => {
    const saved = localStorage.getItem('lede.noteViewMode');
    return saved === 'edit' || saved === 'preview' ? saved : 'live';
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState('');

  const updateViewMode = (mode: NoteViewMode) => {
    setViewMode(mode);
    localStorage.setItem('lede.noteViewMode', mode);
  };

  const previewOnly = viewMode === 'preview';
  const sideBySide = viewMode === 'live' && width >= 540;

  const applyEdit = (nextValue: string, selStart: number, selEnd: number) => {
    onNoteChange(nextValue);
    window.requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(selStart, selEnd);
    });
  };

  const wrapSelection = (before: string, after: string, placeholder: string) => {
    const ta = textareaRef.current;
    if (!ta) {
      onNoteChange(`${noteMd}${before}${placeholder}${after}`);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = noteMd.slice(start, end);
    const body = selected || placeholder;
    const next = noteMd.slice(0, start) + before + body + after + noteMd.slice(end);
    applyEdit(next, start + before.length, start + before.length + body.length);
  };

  const prefixLines = (prefix: string | ((index: number) => string)) => {
    const ta = textareaRef.current;
    if (!ta) {
      const p = typeof prefix === 'function' ? prefix(0) : prefix;
      onNoteChange(noteMd ? `${noteMd}\n${p}` : p);
      return;
    }
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const lineStart = noteMd.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const rawLineEnd = noteMd.indexOf('\n', end);
    const lineEnd = rawLineEnd === -1 ? noteMd.length : rawLineEnd;
    const lines = noteMd.slice(lineStart, lineEnd).split('\n');
    const updated = lines
      .map((ln, idx) => {
        const p = typeof prefix === 'function' ? prefix(idx) : prefix;
        return ln.startsWith(p) ? ln.slice(p.length) : `${p}${ln}`;
      })
      .join('\n');
    const next = noteMd.slice(0, lineStart) + updated + noteMd.slice(lineEnd);
    applyEdit(next, lineStart, lineStart + updated.length);
  };

  const insertDivider = () => {
    const ta = textareaRef.current;
    const pos = ta ? ta.selectionEnd : noteMd.length;
    const prefix = pos > 0 && noteMd[pos - 1] !== '\n' ? '\n\n' : pos > 1 && noteMd[pos - 2] !== '\n' ? '\n' : '';
    const snippet = `${prefix}---\n\n`;
    applyEdit(noteMd.slice(0, pos) + snippet + noteMd.slice(pos), pos + snippet.length, pos + snippet.length);
  };

  const insertTemplate = () => {
    if (viewMode === 'preview') updateViewMode('live');
    const tpl = t.reader.noteTemplateBody;
    const next = noteMd.trim() ? `${noteMd.trimEnd()}\n\n${tpl}\n` : `${tpl}\n`;
    applyEdit(next, next.length, next.length);
  };

  const saveEdit = async (id: string) => {
    await onUpdateHighlight(id, { comment: draftComment });
    setEditingId(null);
  };

  const tbBtn =
    'flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]';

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
        <div className="flex min-h-0 flex-1 flex-col p-3">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] focus-within:border-[var(--accent)]">
            {/* Compact Markdown formatting toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-1 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1.5">
              <div className={`flex flex-wrap items-center gap-0.5 ${previewOnly ? 'pointer-events-none opacity-35' : ''}`}>
                <button type="button" title={t.reader.tbH2} className={tbBtn} onClick={() => prefixLines('## ')}>
                  <Heading2 className="h-3.5 w-3.5" />
                </button>
                <button type="button" title={t.reader.tbH3} className={tbBtn} onClick={() => prefixLines('### ')}>
                  <Heading3 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title={t.reader.tbBold}
                  className={tbBtn}
                  onClick={() => wrapSelection('**', '**', 'bold')}
                >
                  <Bold className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title={t.reader.tbItalic}
                  className={tbBtn}
                  onClick={() => wrapSelection('*', '*', 'italic')}
                >
                  <Italic className="h-3.5 w-3.5" />
                </button>
                <span className="mx-0.5 h-3.5 w-px bg-[var(--border-strong)]" />
                <button type="button" title={t.reader.tbUl} className={tbBtn} onClick={() => prefixLines('- ')}>
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title={t.reader.tbOl}
                  className={tbBtn}
                  onClick={() => prefixLines((i) => `${i + 1}. `)}
                >
                  <ListOrdered className="h-3.5 w-3.5" />
                </button>
                <button type="button" title={t.reader.tbQuote} className={tbBtn} onClick={() => prefixLines('> ')}>
                  <Quote className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  title={t.reader.tbCode}
                  className={tbBtn}
                  onClick={() => wrapSelection('`', '`', 'code')}
                >
                  <Code className="h-3.5 w-3.5" />
                </button>
                <button type="button" title={t.reader.tbHr} className={tbBtn} onClick={insertDivider}>
                  <Minus className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={insertTemplate}
                  className="inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--accent)]"
                >
                  <FilePlus2 className="h-3 w-3" />
                  {t.reader.noteTemplateBtn}
                </button>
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
                      onClick={() => updateViewMode(id)}
                      className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                        viewMode === id
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className={`flex min-h-0 flex-1 ${sideBySide ? 'flex-row' : 'flex-col'}`}>
              {viewMode !== 'preview' && (
                <textarea
                  ref={textareaRef}
                  value={noteMd}
                  onChange={(e) => {
                    onNoteChange(e.target.value);
                    if (viewMode === 'live' && previewRef.current) {
                      const ta = e.currentTarget;
                      const nearEnd = ta.selectionEnd >= ta.value.length - 4;
                      if (nearEnd) {
                        window.requestAnimationFrame(() => {
                          if (previewRef.current) {
                            previewRef.current.scrollTop = previewRef.current.scrollHeight;
                          }
                        });
                      }
                    }
                  }}
                  onScroll={(e) => {
                    if (viewMode !== 'live' || !previewRef.current) return;
                    const ta = e.currentTarget;
                    const maxSrc = ta.scrollHeight - ta.clientHeight;
                    const maxDst = previewRef.current.scrollHeight - previewRef.current.clientHeight;
                    if (maxSrc > 0 && maxDst > 0) {
                      previewRef.current.scrollTop = (ta.scrollTop / maxSrc) * maxDst;
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
                    const k = e.key.toLowerCase();
                    if (k === 'b') {
                      e.preventDefault();
                      wrapSelection('**', '**', 'bold');
                    } else if (k === 'i') {
                      e.preventDefault();
                      wrapSelection('*', '*', 'italic');
                    }
                  }}
                  placeholder={t.reader.notePlaceholder}
                  className={`lede-scroll min-h-0 min-w-0 flex-1 resize-none border-0 bg-transparent p-3.5 text-[13px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:outline-none ${
                    viewMode === 'live'
                      ? sideBySide
                        ? 'border-r border-[var(--border)]'
                        : 'border-b border-[var(--border)]'
                      : ''
                  }`}
                />
              )}
              {viewMode !== 'edit' && (
                <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--elevated)]">
                  {viewMode === 'live' && (
                    <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1 text-[10.5px] font-medium text-[var(--ink-faint)]">
                      {t.reader.noteLiveLabel}
                    </div>
                  )}
                  <div ref={previewRef} className="lede-scroll min-h-0 flex-1 overflow-y-auto p-3.5">
                    {noteMd.trim() ? (
                      <SafeMarkdown source={noteMd} />
                    ) : (
                      <p className="text-[12.5px] text-[var(--ink-faint)]">{t.reader.notePlaceholder}</p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex h-7 items-center justify-between border-t border-[var(--border)] px-3 text-[11px] text-[var(--ink-faint)]">
              <span>{noteSaving ? t.reader.saving : noteMd ? t.meta.saved : 'Markdown'}</span>
              {noteMd.length > 0 && <span className="tabular-nums">{noteMd.length}</span>}
            </div>
          </div>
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
