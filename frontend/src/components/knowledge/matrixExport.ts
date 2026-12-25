import type { ActiveCardField, Highlight, LangId, Paper } from '../../api/types';
import { CARD_FIELD_ORDER, cardFieldLabel, normalizeCard, paperRoleLabel } from './researchCardMeta';

export type MatrixColumnId =
  | 'role'
  | 'one_liner'
  | ActiveCardField
  | 'status'
  | 'tags';

export const ALL_MATRIX_COLUMNS: readonly MatrixColumnId[] = [
  'role',
  'one_liner',
  'problem',
  'method',
  'benchmarks',
  'findings',
  'limitations',
  'status',
  'tags',
];

export const DEFAULT_MATRIX_COLUMNS: readonly MatrixColumnId[] = [
  'role',
  'problem',
  'method',
  'benchmarks',
  'findings',
  'limitations',
];

export function sanitizeMatrixColumns(cols?: string[] | null): MatrixColumnId[] {
  if (!Array.isArray(cols) || cols.length === 0) return [...DEFAULT_MATRIX_COLUMNS];
  const valid = new Set<string>(ALL_MATRIX_COLUMNS);
  const filtered = cols.filter((c): c is MatrixColumnId => valid.has(c));
  return filtered.length > 0 ? Array.from(new Set(filtered)) : [...DEFAULT_MATRIX_COLUMNS];
}

export function matrixColumnLabel(col: MatrixColumnId, lang: LangId): string {
  const zh = lang === 'zh';
  if (col === 'role') return zh ? '课题角色' : 'Role';
  if (col === 'one_liner') return zh ? '一句话定位' : 'One-liner';
  if (col === 'status') return zh ? '阅读状态' : 'Status';
  if (col === 'tags') return zh ? '标签' : 'Tags';
  return cardFieldLabel(col, lang);
}

export function isCardTextColumn(col: MatrixColumnId): col is ActiveCardField {
  return (CARD_FIELD_ORDER as readonly string[]).includes(col);
}

export function resolveMatrixCell(
  paper: Paper,
  col: MatrixColumnId,
  lang: LangId,
): { text: string; isQuoteFallback: boolean; evidence: Highlight[] } {
  const card = normalizeCard(paper.card);
  if (col === 'role') {
    return { text: paperRoleLabel(card.role, lang), isQuoteFallback: false, evidence: [] };
  }
  if (col === 'one_liner') {
    return { text: (paper.one_liner || '').trim(), isQuoteFallback: false, evidence: [] };
  }
  if (col === 'status') {
    const zh = lang === 'zh';
    const map = {
      unread: zh ? '未读' : 'Unread',
      reading: zh ? '在读' : 'Reading',
      done: zh ? '已读' : 'Done',
    };
    return { text: map[paper.reading_status], isQuoteFallback: false, evidence: [] };
  }
  if (col === 'tags') {
    return { text: paper.tags.map((t) => `#${t}`).join(' '), isQuoteFallback: false, evidence: [] };
  }
  const evidence = paper.card_evidence?.[col] ?? [];
  const manual = card[col].trim();
  if (manual) {
    return { text: manual, isQuoteFallback: false, evidence };
  }
  if (evidence.length > 0) {
    const joined = evidence
      .map((h) => h.quote.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' / ');
    return { text: joined, isQuoteFallback: true, evidence };
  }
  return { text: '', isQuoteFallback: false, evidence: [] };
}

function escapeMarkdownCell(raw: string): string {
  return raw
    .replace(/\r?\n+/g, '<br>')
    .replace(/\|/g, '\\|')
    .trim();
}

function paperCitationLabel(paper: Paper): string {
  const bits: string[] = [];
  if (paper.first_author) {
    const surname = paper.first_author.trim().split(/\s+/).slice(-1)[0];
    if (surname) bits.push(surname);
  }
  if (paper.venue_short) bits.push(paper.venue_short);
  if (paper.year) bits.push(String(paper.year));
  const suffix = bits.length > 0 ? ` (${bits.join(', ')})` : '';
  return `${paper.title}${suffix}`;
}

export function exportMatrixMarkdown(
  papers: Paper[],
  columns: readonly MatrixColumnId[],
  lang: LangId,
  heading?: string,
): string {
  const zh = lang === 'zh';
  const headers = [zh ? '论文' : 'Paper', ...columns.map((c) => matrixColumnLabel(c, lang))];
  const lines: string[] = [];
  if (heading?.trim()) {
    lines.push(`## ${heading.trim()}`, '');
  }
  lines.push(`| ${headers.map(escapeMarkdownCell).join(' | ')} |`);
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const paper of papers) {
    const cells = [
      `**${escapeMarkdownCell(paperCitationLabel(paper))}**`,
      ...columns.map((col) => {
        const { text } = resolveMatrixCell(paper, col, lang);
        return text ? escapeMarkdownCell(text) : '—';
      }),
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines.join('\n') + '\n';
}

export function escapeLatex(raw: string): string {
  return raw
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function citeKey(paper: Paper, used: Set<string>): string {
  const surname = (paper.first_author || 'paper')
    .trim()
    .split(/\s+/)
    .slice(-1)[0]
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase() || 'paper';
  const yr = paper.year ? String(paper.year) : 'nd';
  const words = (paper.title.match(/[A-Za-z0-9]+/g) ?? []).filter(
    (w) => !['a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'with'].includes(w.toLowerCase()),
  );
  const base = `${surname}${yr}${(words[0] ?? 'work').toLowerCase().slice(0, 14)}`;
  let key = base;
  let n = 2;
  while (used.has(key)) {
    key = `${base}${n}`;
    n += 1;
  }
  used.add(key);
  return key;
}

export function exportMatrixLatex(
  papers: Paper[],
  columns: readonly MatrixColumnId[],
  lang: LangId,
  caption?: string,
): string {
  const zh = lang === 'zh';
  const colSpec = `l${columns.map(() => 'p{3.2cm}').join('')}`;
  const headerCells = [
    `\\textbf{${escapeLatex(zh ? '论文' : 'Paper')}}`,
    ...columns.map((c) => `\\textbf{${escapeLatex(matrixColumnLabel(c, lang))}}`),
  ];
  const used = new Set<string>();
  const rows = papers.map((paper) => {
    const key = citeKey(paper, used);
    const shortVenue = [paper.venue_short, paper.year].filter(Boolean).join(' ');
    const titlePart = escapeLatex(paper.title.length > 52 ? `${paper.title.slice(0, 51).trimEnd()}...` : paper.title);
    const paperCell = shortVenue
      ? `${titlePart} (${escapeLatex(shortVenue)})~\\cite{${key}}`
      : `${titlePart}~\\cite{${key}}`;
    const cells = [
      paperCell,
      ...columns.map((col) => {
        const { text } = resolveMatrixCell(paper, col, lang);
        return text ? escapeLatex(text) : '--';
      }),
    ];
    return `    ${cells.join(' & ')} \\\\`;
  });

  const cap = escapeLatex(caption?.trim() || (zh ? '文献对比矩阵' : 'Literature Comparison Matrix'));
  return [
    '% Requires \\usepackage{booktabs}',
    '\\begin{table*}[t]',
    '  \\centering',
    '  \\small',
    `  \\caption{${cap}}`,
    `  \\begin{tabular}{${colSpec}}`,
    '    \\toprule',
    `    ${headerCells.join(' & ')} \\\\`,
    '    \\midrule',
    ...rows,
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table*}',
    '',
  ].join('\n');
}

export function triggerTextDownload(content: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
