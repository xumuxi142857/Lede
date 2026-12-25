import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Columns3,
  Copy,
  CornerDownLeft,
  Download,
  FileCode2,
  FileText,
  NotebookPen,
  Quote,
  Star,
} from 'lucide-react';
import type { ActiveCardField, Highlight, Paper, PaperCard, PaperRole, ReadingStatus } from '../../api/types';
import { useI18n } from '../../i18n';
import type { OpenPaperOptions } from '../../pages/LibraryPage';
import {
  ALL_MATRIX_COLUMNS,
  DEFAULT_MATRIX_COLUMNS,
  exportMatrixLatex,
  exportMatrixMarkdown,
  isCardTextColumn,
  matrixColumnLabel,
  resolveMatrixCell,
  triggerTextDownload,
  type MatrixColumnId,
} from '../knowledge/matrixExport';
import {
  CARD_FIELD_META,
  PAPER_ROLE_META,
  PAPER_ROLE_ORDER,
  normalizeCard,
  paperRoleLabel,
} from '../knowledge/researchCardMeta';
import { InlinePaperTags } from './InlinePaperTags';
import '../../styles/comparisonMatrix.css';

interface ComparisonMatrixProps {
  papers: Paper[];
  allTags?: string[];
  scopeTitle: string;
  columns: MatrixColumnId[];
  onColumnsChange: (next: MatrixColumnId[]) => void;
  onOpenPaper: (paperId: string, opts?: OpenPaperOptions) => void;
  onSaveCell: (
    paperId: string,
    patch: { one_liner?: string; reading_status?: ReadingStatus; card?: Partial<PaperCard>; tags?: string[] },
  ) => Promise<void>;
  onWriteToCollectionNote?: (markdown: string) => Promise<void>;
}

const NEXT_STATUS: Record<ReadingStatus, ReadingStatus> = {
  unread: 'reading',
  reading: 'done',
  done: 'unread',
};

export function ComparisonMatrix({
  papers,
  allTags = [],
  scopeTitle,
  columns,
  onColumnsChange,
  onOpenPaper,
  onSaveCell,
  onWriteToCollectionNote,
}: ComparisonMatrixProps) {
  const { lang } = useI18n();
  const zh = lang === 'zh';

  const [colMenuOpen, setColMenuOpen] = useState(false);
  const colMenuRef = useRef<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState<{ paperId: string; col: MatrixColumnId; value: string } | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [openEvidence, setOpenEvidence] = useState<{ paperId: string; field: ActiveCardField } | null>(null);
  const [copiedKind, setCopiedKind] = useState<'md' | 'tex' | 'note' | null>(null);

  useEffect(() => {
    if (!colMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (colMenuRef.current && !colMenuRef.current.contains(e.target as Node)) {
        setColMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [colMenuOpen]);

  const filledStats = useMemo(() => {
    let filledPapers = 0;
    let totalEvidence = 0;
    for (const p of papers) {
      const card = normalizeCard(p.card);
      const evCount = p.card_evidence
        ? Object.values(p.card_evidence).reduce((s, list) => s + list.length, 0)
        : 0;
      totalEvidence += evCount;
      const hasAny =
        Boolean(card.role || p.one_liner.trim() || evCount > 0) ||
        Boolean(card.problem || card.method || card.benchmarks || card.findings || card.limitations);
      if (hasAny) filledPapers += 1;
    }
    return { filledPapers, totalEvidence };
  }, [papers]);

  const flashCopied = (kind: 'md' | 'tex' | 'note') => {
    setCopiedKind(kind);
    window.setTimeout(() => setCopiedKind((cur) => (cur === kind ? null : cur)), 1800);
  };

  const handleCopyMarkdown = async () => {
    const md = exportMatrixMarkdown(papers, columns, lang, scopeTitle);
    try {
      await navigator.clipboard.writeText(md);
      flashCopied('md');
    } catch {
      triggerTextDownload(md, `${scopeTitle || 'lede-matrix'}.md`, 'text/markdown;charset=utf-8');
    }
  };

  const handleCopyLatex = async () => {
    const tex = exportMatrixLatex(papers, columns, lang, scopeTitle);
    try {
      await navigator.clipboard.writeText(tex);
      flashCopied('tex');
    } catch {
      triggerTextDownload(tex, `${scopeTitle || 'lede-matrix'}.tex`, 'application/x-tex;charset=utf-8');
    }
  };

  const handleDownloadMarkdown = () => {
    const md = exportMatrixMarkdown(papers, columns, lang, scopeTitle);
    const slug = (scopeTitle || 'lede-matrix').replace(/[\\/:*?"<>|]+/g, '_');
    triggerTextDownload(md, `${slug}-matrix.md`, 'text/markdown;charset=utf-8');
  };

  const handlePushToCollectionNote = async () => {
    if (!onWriteToCollectionNote) return;
    const md = exportMatrixMarkdown(papers, columns, lang, `${scopeTitle} · ${zh ? '对比矩阵' : 'Matrix'}`);
    await onWriteToCollectionNote(md);
    flashCopied('note');
  };

  const commitEdit = async () => {
    if (!editing) return;
    const { paperId, col, value } = editing;
    setEditing(null);
    const key = `${paperId}:${col}`;
    setSavingKey(key);
    try {
      if (col === 'one_liner') {
        await onSaveCell(paperId, { one_liner: value });
      } else if (isCardTextColumn(col)) {
        await onSaveCell(paperId, { card: { [col]: value } });
      }
    } finally {
      setSavingKey((cur) => (cur === key ? null : cur));
    }
  };

  const toggleColumn = (col: MatrixColumnId) => {
    if (columns.includes(col)) {
      if (columns.length <= 1) return;
      onColumnsChange(columns.filter((c) => c !== col));
    } else {
      const next = ALL_MATRIX_COLUMNS.filter((c) => columns.includes(c) || c === col);
      onColumnsChange(next);
    }
  };

  const renderEvidenceList = (paper: Paper, field: ActiveCardField, evidence: Highlight[]) => (
    <div className="mt-2 rounded-lg border border-[var(--border-strong)] bg-[var(--elevated)] p-2 shadow-[var(--shadow-popover)]">
      <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-[var(--ink-muted)]">
        <span>{zh ? '原文证据（点击直跳）' : 'Anchored quotes (click to jump)'}</span>
        <button
          type="button"
          onClick={() => setOpenEvidence(null)}
          className="text-[var(--ink-faint)] hover:text-[var(--ink)]"
        >
          {zh ? '收起' : 'Hide'}
        </button>
      </div>
      <ul className="space-y-1.5">
        {evidence.map((hl) => (
          <li key={hl.id}>
            <button
              type="button"
              onClick={() =>
                onOpenPaper(paper.id, {
                  blockId: hl.block_id,
                  panel: 'card',
                  title: paper.title,
                })
              }
              className="group block w-full rounded-md border-l-2 bg-[var(--surface-subtle)] px-2 py-1 text-left text-[11.5px] leading-relaxed text-[var(--ink-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--ink)]"
              style={{ borderColor: CARD_FIELD_META[field].barVar, fontFamily: 'var(--font-reading-stix)' }}
            >
              <span>“{hl.quote}”</span>
              <span className="mt-0.5 flex items-center gap-1 font-sans text-[10.5px] text-[var(--accent)]">
                <CornerDownLeft className="h-3 w-3" />
                {zh ? '跳回原文段落' : 'Open passage'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="space-y-3">
      {/* Matrix action toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2 text-[var(--ink-secondary)]">
          <span className="font-medium text-[var(--ink)]">{scopeTitle}</span>
          <span className="text-[var(--ink-faint)]">·</span>
          <span>
            {zh
              ? `${papers.length} 篇论文（${filledStats.filledPapers} 篇已填卡片，${filledStats.totalEvidence} 条原文证据）`
              : `${papers.length} papers (${filledStats.filledPapers} with cards, ${filledStats.totalEvidence} quotes)`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Column visibility toggle */}
          <div className="relative" ref={colMenuRef}>
            <button
              type="button"
              aria-expanded={colMenuOpen}
              onClick={() => setColMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
            >
              <Columns3 className="h-3.5 w-3.5" />
              {zh ? '对比列' : 'Columns'}
            </button>
            {colMenuOpen && (
              <div className="absolute right-0 z-20 mt-1.5 w-48 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] p-2 shadow-[var(--shadow-popover)]">
                <div className="mb-1.5 flex items-center justify-between px-1 text-[11px] font-medium text-[var(--ink-muted)]">
                  <span>{zh ? '显示列' : 'Visible columns'}</span>
                  <button
                    type="button"
                    onClick={() => onColumnsChange([...DEFAULT_MATRIX_COLUMNS])}
                    className="text-[var(--accent)] hover:underline"
                  >
                    {zh ? '恢复默认' : 'Reset'}
                  </button>
                </div>
                <div className="space-y-0.5">
                  {ALL_MATRIX_COLUMNS.map((col) => {
                    const checked = columns.includes(col);
                    return (
                      <label
                        key={col}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleColumn(col)}
                          className="accent-[var(--accent)]"
                        />
                        <span>{matrixColumnLabel(col, lang)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
          >
            {copiedKind === 'md' ? <Check className="h-3.5 w-3.5 text-[var(--accent)]" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedKind === 'md' ? (zh ? '已复制 MD' : 'Copied MD') : (zh ? '复制 Markdown' : 'Copy MD')}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyLatex()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2.5 py-1 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
          >
            {copiedKind === 'tex' ? <Check className="h-3.5 w-3.5 text-[var(--accent)]" /> : <FileCode2 className="h-3.5 w-3.5" />}
            {copiedKind === 'tex' ? (zh ? '已复制 LaTeX' : 'Copied LaTeX') : (zh ? '复制 LaTeX' : 'Copy LaTeX')}
          </button>

          <button
            type="button"
            onClick={handleDownloadMarkdown}
            title={zh ? '下载 Markdown 对比表' : 'Download Markdown table'}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--elevated)] px-2 py-1 text-[12px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
          >
            <Download className="h-3.5 w-3.5" />
            <span>.md</span>
          </button>

          {onWriteToCollectionNote && (
            <button
              type="button"
              onClick={() => void handlePushToCollectionNote()}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--shell-hover)]"
            >
              {copiedKind === 'note' ? <Check className="h-3.5 w-3.5" /> : <NotebookPen className="h-3.5 w-3.5" />}
              {copiedKind === 'note' ? (zh ? '已写入专栏笔记' : 'Added to note') : (zh ? '写入专栏笔记' : 'To topic note')}
            </button>
          )}
        </div>
      </div>

      {/* Scrollable sticky-header & sticky-first-column semantic comparison table */}
      <div
        tabIndex={0}
        role="region"
        aria-label={zh ? `${scopeTitle} 论文对比矩阵` : `${scopeTitle} comparison matrix`}
        className="lede-matrix-wrap lede-scroll"
      >
        <table className="lede-matrix-table">
          <thead>
            <tr>
              <th scope="col">{zh ? '论文' : 'Paper'}</th>
              {columns.map((col) => (
                <th scope="col" key={col}>
                  <span className="inline-flex items-center gap-1.5">
                    {isCardTextColumn(col) && (
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: CARD_FIELD_META[col].barVar }}
                        aria-hidden="true"
                      />
                    )}
                    {matrixColumnLabel(col, lang)}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {papers.map((paper) => {
              const card = normalizeCard(paper.card);
              const roleSpec = card.role ? PAPER_ROLE_META[card.role] : null;
              return (
                <tr key={paper.id}>
                  <th scope="row">
                    <div className="space-y-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenPaper(paper.id, { title: paper.title, openPdf: paper.parse_status !== 'ready' })}
                        className="line-clamp-2 text-left text-[13.5px] leading-snug font-medium text-[var(--ink)] hover:text-[var(--accent)]"
                        style={{ fontFamily: 'var(--font-reading-serif)' }}
                      >
                        {paper.title}
                      </button>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                        {paper.first_author && <span className="max-w-[115px] truncate">{paper.first_author}</span>}
                        {(paper.venue_short || paper.year) && (
                          <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                            {[paper.venue_short, paper.year].filter(Boolean).join(' ')}
                          </span>
                        )}
                        {paper.star_level > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-[var(--star-active)]" aria-label={`${paper.star_level} stars`}>
                            <Star className="h-3 w-3 fill-current" />
                            <span className="tabular-nums">{paper.star_level}</span>
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenPaper(paper.id, { title: paper.title, panel: 'card' })}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                      >
                        <FileText className="h-3 w-3" />
                        {zh ? '打开精读卡片' : 'Open card'}
                      </button>
                    </div>
                  </th>

                  {columns.map((col) => {
                    const cellKey = `${paper.id}:${col}`;
                    const isSaving = savingKey === cellKey;

                    if (col === 'role') {
                      return (
                        <td key={col} className="lede-matrix-col-compact">
                          <select
                            aria-label={`${paper.title} ${matrixColumnLabel(col, lang)}`}
                            value={card.role}
                            onChange={(e) => {
                              const nextRole = e.target.value as PaperRole;
                              void onSaveCell(paper.id, { card: { role: nextRole } });
                            }}
                            className={`w-full cursor-pointer rounded-full border px-2 py-0.5 text-[11.5px] transition-colors focus:border-[var(--accent)] focus:outline-none ${
                              roleSpec
                                ? 'font-medium text-[var(--ink)]'
                                : 'border-transparent bg-transparent text-[var(--ink-faint)] hover:border-[var(--border)] hover:bg-[var(--surface)] hover:text-[var(--ink-secondary)]'
                            }`}
                            style={
                              roleSpec
                                ? { backgroundColor: roleSpec.bgVar, borderColor: roleSpec.borderVar }
                                : undefined
                            }
                          >
                            <option value="">{zh ? '—' : '—'}</option>
                            {PAPER_ROLE_ORDER.map((r) => (
                              <option key={r} value={r}>{paperRoleLabel(r, lang)}</option>
                            ))}
                          </select>
                        </td>
                      );
                    }

                    if (col === 'status') {
                      const { text } = resolveMatrixCell(paper, 'status', lang);
                      return (
                        <td key={col} className="lede-matrix-col-compact">
                          <button
                            type="button"
                            onClick={() => void onSaveCell(paper.id, { reading_status: NEXT_STATUS[paper.reading_status] })}
                            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
                          >
                            {text}
                          </button>
                        </td>
                      );
                    }

                    if (col === 'tags') {
                      return (
                        <td key={col} className="lede-matrix-col-compact">
                          <InlinePaperTags
                            paperTitle={paper.title}
                            tags={paper.tags}
                            allTags={allTags}
                            onSaveTags={(nextTags) => onSaveCell(paper.id, { tags: nextTags })}
                          />
                        </td>
                      );
                    }

                    // Editable text cells: one_liner + 5 card dimensions
                    const isEditingThis = editing?.paperId === paper.id && editing.col === col;
                    const resolved = resolveMatrixCell(paper, col, lang);
                    const field = isCardTextColumn(col) ? col : null;
                    const evidenceOpen =
                      field !== null && openEvidence?.paperId === paper.id && openEvidence.field === field;

                    return (
                      <td key={col}>
                        {isEditingThis ? (
                          <div className="space-y-1.5">
                            <textarea
                              autoFocus
                              rows={3}
                              maxLength={col === 'one_liner' ? 600 : 2000}
                              value={editing.value}
                              onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                              onBlur={() => void commitEdit()}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setEditing(null);
                                } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                  e.preventDefault();
                                  void commitEdit();
                                }
                              }}
                              className="w-full resize-y rounded-lg border border-[var(--accent)] bg-[var(--surface)] p-2 text-[12.5px] leading-relaxed text-[var(--ink)] focus:outline-none"
                            />
                            <div className="flex items-center justify-between text-[10.5px] text-[var(--ink-faint)]">
                              <span>{zh ? 'Ctrl+Enter 保存 · Esc 取消' : 'Ctrl+Enter save · Esc cancel'}</span>
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => void commitEdit()}
                                className="font-medium text-[var(--accent)]"
                              >
                                {zh ? '保存' : 'Save'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div>
                            <button
                              type="button"
                              onClick={() => {
                                const initialText =
                                  col === 'one_liner'
                                    ? paper.one_liner || ''
                                    : field
                                      ? normalizeCard(paper.card)[field]
                                      : '';
                                setEditing({ paperId: paper.id, col, value: initialText });
                              }}
                              className={`group/cell block min-h-[28px] w-full rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-[var(--shell-hover)] ${
                                isSaving ? 'opacity-60' : ''
                              }`}
                            >
                              {resolved.text ? (
                                <span
                                  className={
                                    resolved.isQuoteFallback
                                      ? 'line-clamp-4 italic text-[var(--ink-secondary)]'
                                      : 'line-clamp-4 whitespace-pre-wrap text-[var(--ink)]'
                                  }
                                >
                                  {resolved.isQuoteFallback ? `“${resolved.text}”` : resolved.text}
                                </span>
                              ) : (
                                <span className="text-[11.5px] text-[var(--ink-faint)]">
                                  <span className="opacity-50 group-hover/cell:hidden group-focus-visible/cell:hidden">—</span>
                                  <span className="hidden text-[var(--accent)] group-hover/cell:inline group-focus-visible/cell:inline">
                                    {zh ? '+ 填写' : '+ Add'}
                                  </span>
                                </span>
                              )}
                            </button>

                            {field && resolved.evidence.length > 0 && (
                              <div className="mt-1.5">
                                <button
                                  type="button"
                                  aria-expanded={evidenceOpen}
                                  onClick={() =>
                                    setOpenEvidence(evidenceOpen ? null : { paperId: paper.id, field })
                                  }
                                  className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--ink-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                                >
                                  <Quote className="h-2.5 w-2.5" />
                                  {zh
                                    ? `${resolved.evidence.length} 条原文证据`
                                    : `${resolved.evidence.length} quote${resolved.evidence.length > 1 ? 's' : ''}`}
                                </button>
                                {evidenceOpen && renderEvidenceList(paper, field, resolved.evidence)}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
