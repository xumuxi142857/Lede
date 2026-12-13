import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import HighlightMark from '@tiptap/extension-highlight';
import {
  Bold,
  CheckSquare,
  Code,
  Code2,
  Eye,
  FilePlus2,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  List,
  ListOrdered,
  Minus,
  Plus,
  Quote,
  Redo2,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { markdownToHtml, tiptapJsonToMarkdown } from '../../utils/noteMarkdown';
import type { NoteDraftState } from './useNoteDraft';

export interface NoteTemplateItem {
  id: string;
  label: string;
  desc?: string;
  markdown: string;
}

export interface NoteQuickAction {
  id: string;
  label: string;
  desc?: string;
  onClick: () => void;
}

interface RichNoteEditorProps {
  draft: NoteDraftState;
  placeholder?: string;
  compact?: boolean;
  templates?: NoteTemplateItem[];
  quickActions?: NoteQuickAction[];
  toolbarRight?: ReactNode;
  footerRight?: ReactNode;
}

interface SlashItem {
  id: string;
  label: string;
  hint: string;
  icon: ReactNode;
  run: () => void;
}

export function RichNoteEditor({
  draft,
  placeholder,
  compact = false,
  templates = [],
  quickActions = [],
  toolbarRight,
  footerRight,
}: RichNoteEditorProps) {
  const { t, lang } = useI18n();
  const { value, change: onChange, status } = draft;
  const isZh = lang === 'zh';
  const hasRecovery = status === 'recovered' || status === 'conflict';
  const [initialHtml] = useState(() => markdownToHtml(value));
  const [sourceMode, setSourceMode] = useState(false);
  const [insertOpen, setInsertOpen] = useState(false);
  const [slashPos, setSlashPos] = useState<{ top: number; left: number } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const insertMenuRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      HighlightMark.configure({ multicolor: false }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: placeholder || t.reader.notePlaceholder,
      }),
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        class: `lede-tiptap ${compact ? 'min-h-[120px]' : 'min-h-[240px]'}`,
      },
    },
    onUpdate: ({ editor: ed }) => {
      const md = tiptapJsonToMarkdown(ed.getJSON());
      lastEmittedRef.current = md;
      onChangeRef.current(md);

      // Detect "/" slash trigger on an empty paragraph for effortless block insertion
      const { selection } = ed.state;
      if (selection.empty) {
        const $from = selection.$from;
        const parentText = $from.parent.textContent;
        if (parentText === '/' && $from.parent.type.name === 'paragraph') {
          try {
            const coords = ed.view.coordsAtPos(selection.from);
            const host = rootRef.current?.getBoundingClientRect();
            if (host) {
              setSlashPos({
                top: Math.max(40, Math.min(host.height - 230, coords.bottom - host.top + 6)),
                left: Math.max(12, Math.min(host.width - 236, coords.left - host.left)),
              });
              setSlashIndex(0);
              return;
            }
          } catch {
            // ignore coordinate edge cases
          }
        }
      }
      setSlashPos(null);
    },
  });

  // Sync external updates (switching paper, clicking Quote-to-Note, importing highlights, or exiting source mode)
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
  }, [editor, value]);

  // Close "+ Insert" menu on outside click
  useEffect(() => {
    if (!insertOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (insertMenuRef.current && !insertMenuRef.current.contains(e.target as Node)) {
        setInsertOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInsertOpen(false);
    };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [insertOpen]);

  const appendMarkdownBlock = useCallback(
    (snippet: string) => {
      const next = value.trim() ? `${value.trimEnd()}\n\n${snippet.trim()}` : snippet.trim();
      lastEmittedRef.current = '';
      onChange(next);
      if (editor && !sourceMode) {
        editor.commands.setContent(markdownToHtml(next), { emitUpdate: false });
        lastEmittedRef.current = next;
        window.requestAnimationFrame(() => {
          editor.commands.focus('end');
        });
      }
    },
    [editor, onChange, sourceMode, value],
  );

  const clearLeadingSlash = useCallback(() => {
    if (!editor) return;
    const { selection } = editor.state;
    const $from = selection.$from;
    if ($from.parent.textContent === '/') {
      editor
        .chain()
        .focus()
        .deleteRange({ from: $from.start(), to: $from.end() })
        .run();
    }
    setSlashPos(null);
  }, [editor]);

  const slashItems = useMemo<SlashItem[]>(() => {
    if (!editor) return [];
    const base: SlashItem[] = [
      {
        id: 'h2',
        label: t.reader.tbH2,
        hint: '##',
        icon: <Heading2 className="h-3.5 w-3.5" />,
        run: () => {
          clearLeadingSlash();
          editor.chain().focus().toggleHeading({ level: 2 }).run();
        },
      },
      {
        id: 'h3',
        label: t.reader.tbH3,
        hint: '###',
        icon: <Heading3 className="h-3.5 w-3.5" />,
        run: () => {
          clearLeadingSlash();
          editor.chain().focus().toggleHeading({ level: 3 }).run();
        },
      },
      {
        id: 'task',
        label: t.reader.tbTask,
        hint: '[ ]',
        icon: <CheckSquare className="h-3.5 w-3.5" />,
        run: () => {
          clearLeadingSlash();
          editor.chain().focus().toggleTaskList().run();
        },
      },
      {
        id: 'ul',
        label: t.reader.tbUl,
        hint: '-',
        icon: <List className="h-3.5 w-3.5" />,
        run: () => {
          clearLeadingSlash();
          editor.chain().focus().toggleBulletList().run();
        },
      },
      {
        id: 'quote',
        label: t.reader.tbQuote,
        hint: '>',
        icon: <Quote className="h-3.5 w-3.5" />,
        run: () => {
          clearLeadingSlash();
          editor.chain().focus().toggleBlockquote().run();
        },
      },
      {
        id: 'hr',
        label: t.reader.tbHr,
        hint: '---',
        icon: <Minus className="h-3.5 w-3.5" />,
        run: () => {
          clearLeadingSlash();
          editor.chain().focus().setHorizontalRule().run();
        },
      },
    ];
    for (const tpl of templates) {
      base.push({
        id: `tpl-${tpl.id}`,
        label: tpl.label,
        hint: t.reader.noteTemplateBtn,
        icon: <FilePlus2 className="h-3.5 w-3.5 text-[var(--accent)]" />,
        run: () => {
          clearLeadingSlash();
          appendMarkdownBlock(tpl.markdown);
        },
      });
    }
    return base;
  }, [appendMarkdownBlock, clearLeadingSlash, editor, t, templates]);

  // Keyboard navigation inside the "/" quick-insert menu
  useEffect(() => {
    if (!slashPos || slashItems.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((idx) => (idx + 1) % slashItems.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((idx) => (idx - 1 + slashItems.length) % slashItems.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        slashItems[slashIndex]?.run();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setSlashPos(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [slashIndex, slashItems, slashPos]);

  const isEmpty = !value.trim();

  return (
    <div
      ref={rootRef}
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          if (!hasRecovery) void draft.retry();
        }
      }}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--elevated)] shadow-[var(--shadow-sm)] focus-within:border-[var(--accent)]"
    >
      {/* Visual WYSIWYG formatting toolbar — clean 2-tier layout with zero orphan rows */}
      <div
        role="toolbar"
        aria-label={t.reader.tabNote}
        className="space-y-1 border-b border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1.5"
      >
        <div className="flex items-center justify-between gap-1">
          <div
            role="group"
            aria-label="Text style"
            className={`flex items-center gap-0.5 ${sourceMode ? 'pointer-events-none opacity-35' : ''}`}
          >
            <button
              type="button"
              title={t.reader.tbH2}
              aria-label={t.reader.tbH2}
              aria-pressed={Boolean(editor?.isActive('heading', { level: 2 }))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <Heading2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbH3}
              aria-label={t.reader.tbH3}
              aria-pressed={Boolean(editor?.isActive('heading', { level: 3 }))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              <Heading3 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbBold}
              aria-label={t.reader.tbBold}
              aria-pressed={Boolean(editor?.isActive('bold'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <Bold className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbItalic}
              aria-label={t.reader.tbItalic}
              aria-pressed={Boolean(editor?.isActive('italic'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <Italic className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbHighlight}
              aria-label={t.reader.tbHighlight}
              aria-pressed={Boolean(editor?.isActive('highlight'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleHighlight().run()}
            >
              <Highlighter className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbCode}
              aria-label={t.reader.tbCode}
              aria-pressed={Boolean(editor?.isActive('code'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleCode().run()}
            >
              <Code className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {(templates.length > 0 || quickActions.length > 0) && (
              <div ref={insertMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setInsertOpen((v) => !v)}
                  aria-expanded={insertOpen}
                  className={`inline-flex min-h-[26px] items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                    insertOpen
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--elevated)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                  }`}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>{t.reader.noteInsertBtn}</span>
                </button>
                {insertOpen && (
                  <div className="absolute top-full right-0 z-30 mt-1.5 w-56 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] p-1.5 text-[12px] shadow-[var(--shadow-popover)]">
                    {templates.length > 0 && (
                      <>
                        <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-faint)]">
                          {t.reader.noteTemplatesLabel}
                        </div>
                        {templates.map((tpl) => (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => {
                              setInsertOpen(false);
                              if (sourceMode) setSourceMode(false);
                              appendMarkdownBlock(tpl.markdown);
                            }}
                            className="flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--shell-hover)]"
                          >
                            <span className="font-medium text-[var(--ink)]">{tpl.label}</span>
                            {tpl.desc && <span className="text-[10.5px] text-[var(--ink-faint)]">{tpl.desc}</span>}
                          </button>
                        ))}
                      </>
                    )}
                    {quickActions.length > 0 && (
                      <>
                        {templates.length > 0 && <hr className="my-1 border-[var(--border)]" />}
                        {quickActions.map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => {
                              setInsertOpen(false);
                              act.onClick();
                            }}
                            className="flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--accent-soft)]"
                          >
                            <span className="font-medium text-[var(--accent)]">{act.label}</span>
                            {act.desc && <span className="text-[10.5px] text-[var(--ink-faint)]">{act.desc}</span>}
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            {toolbarRight}
          </div>
        </div>

        <div
          className={`flex items-center justify-between gap-1 ${sourceMode ? 'pointer-events-none opacity-35' : ''}`}
        >
          <div role="group" aria-label="Lists and blocks" className="flex items-center gap-0.5">
            <button
              type="button"
              title={t.reader.tbUl}
              aria-label={t.reader.tbUl}
              aria-pressed={Boolean(editor?.isActive('bulletList'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbOl}
              aria-label={t.reader.tbOl}
              aria-pressed={Boolean(editor?.isActive('orderedList'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbTask}
              aria-label={t.reader.tbTask}
              aria-pressed={Boolean(editor?.isActive('taskList'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleTaskList().run()}
            >
              <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbQuote}
              aria-label={t.reader.tbQuote}
              aria-pressed={Boolean(editor?.isActive('blockquote'))}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            >
              <Quote className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbHr}
              aria-label={t.reader.tbHr}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
            >
              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div role="group" aria-label="History" className="flex items-center gap-0.5">
            <button
              type="button"
              title={t.reader.tbUndo}
              aria-label={t.reader.tbUndo}
              aria-disabled={!editor?.can().undo()}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().undo().run()}
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              title={t.reader.tbRedo}
              aria-label={t.reader.tbRedo}
              aria-disabled={!editor?.can().redo()}
              className="lede-tb-btn"
              onClick={() => editor?.chain().focus().redo().run()}
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Main writing surface: WYSIWYG by default, optional Markdown source mode */}
      {sourceMode ? (
        <textarea
          value={value}
          onChange={(e) => {
            lastEmittedRef.current = e.target.value;
            onChange(e.target.value);
          }}
          placeholder={placeholder || t.reader.notePlaceholder}
          className={`lede-scroll min-h-0 flex-1 resize-none border-0 bg-transparent p-3.5 text-[12.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:outline-none ${
            compact ? 'min-h-[140px]' : ''
          }`}
          style={{ fontFamily: 'var(--font-mono)' }}
        />
      ) : (
        <div
          className={`lede-scroll relative min-h-0 flex-1 overflow-y-auto px-4 py-3.5 ${
            compact ? 'max-h-[300px]' : ''
          }`}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              editor?.commands.focus('end');
            }
          }}
        >
          <EditorContent editor={editor} />

          {/* Zero-blank-page starter chips for effortless first-time note taking */}
          {isEmpty && (templates.length > 0 || quickActions.length > 0) && (
            <div className="mt-5 rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)]/75 p-3">
              <div className="mb-2 flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-muted)]">
                <Sparkles className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />
                <span>{t.reader.noteStarterHint}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => appendMarkdownBlock(tpl.markdown)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
                  >
                    <FilePlus2 className="h-3 w-3" aria-hidden="true" />
                    {tpl.label}
                  </button>
                ))}
                {quickActions.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    onClick={act.onClick}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--accent)] transition-colors hover:border-[var(--accent)]"
                  >
                    <Quote className="h-3 w-3" aria-hidden="true" />
                    {act.label}
                  </button>
                ))}
              </div>
              <p className="mt-2.5 text-[11px] text-[var(--ink-faint)]">{t.reader.noteSlashHint}</p>
            </div>
          )}
        </div>
      )}

      {/* "/" quick-insert floating menu */}
      {slashPos && !sourceMode && slashItems.length > 0 && (
        <div
          style={{ top: slashPos.top, left: slashPos.left }}
          className="absolute z-30 w-56 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] p-1.5 text-[12px] shadow-[var(--shadow-popover)]"
        >
          <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--ink-faint)]">
            {t.reader.noteSlashTitle}
          </div>
          {slashItems.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                item.run();
              }}
              onMouseEnter={() => setSlashIndex(idx)}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                idx === slashIndex
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]'
              }`}
            >
              <span className="flex items-center gap-2 font-medium">
                {item.icon}
                {item.label}
              </span>
              <span
                className="text-[10.5px] text-[var(--ink-faint)]"
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {item.hint}
              </span>
            </button>
          ))}
        </div>
      )}

      {(hasRecovery || status === 'failed') && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
          <span className="flex-1 basis-36 text-[var(--ink-secondary)]">
            {status === 'conflict'
              ? (isZh ? '草稿与已存笔记不同。请选择要保留的版本。' : 'Draft differs from the saved note. Choose a version.')
              : status === 'recovered'
                ? (isZh ? '已恢复未保存的草稿' : 'Unsaved draft restored')
                : draft.backedUp
                  ? (isZh ? '保存失败，草稿已保留' : 'Save failed. Draft kept locally.')
                  : (isZh ? '保存失败，请勿关闭' : 'Save failed. Keep this tab open.')}
          </span>
          {hasRecovery && (
            <button type="button" onClick={draft.useSaved} className="underline underline-offset-2">
              {isZh ? '使用已存版' : 'Use saved'}
            </button>
          )}
          <button type="button" onClick={draft.retry} className="rounded bg-[var(--accent)] px-2 py-1 text-[var(--accent-contrast)]">
            {hasRecovery ? (isZh ? '保存草稿' : 'Save draft') : (isZh ? '重试' : 'Retry')}
          </button>
        </div>
      )}

      {/* Only a confirmed server response may show "Saved". */}
      <div className="flex min-h-[28px] items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)]/60 px-3 py-1 text-[11px] text-[var(--ink-faint)]">
        <div className="flex items-center gap-2">
          <span role="status">
            {status === 'saving'
              ? t.reader.saving
              : status === 'saved'
                ? (value.trim() ? t.meta.saved : t.reader.noteAutosave)
                : (isZh ? '未保存' : 'Unsaved')}
          </span>
          {value.length > 0 && <span className="tabular-nums">{value.length}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          {footerRight}
          <button
            type="button"
            onClick={() => {
              if (sourceMode && editor) {
                lastEmittedRef.current = value;
                editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
              }
              setSourceMode((v) => !v);
            }}
            title={sourceMode ? t.reader.noteVisualMode : t.reader.noteSourceMode}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            {sourceMode ? (
              <>
                <Eye className="h-3 w-3" aria-hidden="true" />
                <span>{t.reader.noteVisualMode}</span>
              </>
            ) : (
              <>
                <Code2 className="h-3 w-3" aria-hidden="true" />
                <span>{t.reader.noteSourceMode}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
