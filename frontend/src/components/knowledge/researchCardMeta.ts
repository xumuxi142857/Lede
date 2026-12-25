import type { ActiveCardField, Highlight, HighlightColor, LangId, Paper, PaperCard, PaperRole } from '../../api/types';

export const CARD_FIELD_ORDER: readonly ActiveCardField[] = [
  'problem',
  'method',
  'benchmarks',
  'findings',
  'limitations',
];

export const EMPTY_PAPER_CARD: PaperCard = {
  role: '',
  problem: '',
  method: '',
  benchmarks: '',
  findings: '',
  limitations: '',
};

export interface CardFieldSpec {
  id: ActiveCardField;
  labelZh: string;
  labelEn: string;
  shortZh: string;
  shortEn: string;
  placeholderZh: string;
  placeholderEn: string;
  defaultColor: HighlightColor;
  barVar: string;
  tintVar: string;
}

export const CARD_FIELD_META: Record<ActiveCardField, CardFieldSpec> = {
  problem: {
    id: 'problem',
    labelZh: '研究问题',
    labelEn: 'Problem / RQ',
    shortZh: '问题',
    shortEn: 'Problem',
    placeholderZh: '这篇论文要解决的核心痛点或研究问题…',
    placeholderEn: 'Core gap or research question addressed…',
    defaultColor: 'slate',
    barVar: 'var(--hl-slate-bar)',
    tintVar: 'var(--hl-slate)',
  },
  method: {
    id: 'method',
    labelZh: '核心方法',
    labelEn: 'Method',
    shortZh: '方法',
    shortEn: 'Method',
    placeholderZh: '核心思路、框架、关键模块或训练/推理机制…',
    placeholderEn: 'Key architecture, algorithm, or prompting/training mechanism…',
    defaultColor: 'amber',
    barVar: 'var(--hl-amber-bar)',
    tintVar: 'var(--hl-amber)',
  },
  benchmarks: {
    id: 'benchmarks',
    labelZh: '数据集与基准',
    labelEn: 'Benchmarks',
    shortZh: '基准',
    shortEn: 'Data',
    placeholderZh: '评测集、对比基线、指标（如 ToMi, BigToM, Acc）…',
    placeholderEn: 'Datasets, baselines, and evaluation metrics…',
    defaultColor: 'sage',
    barVar: 'var(--hl-sage-bar)',
    tintVar: 'var(--hl-sage)',
  },
  findings: {
    id: 'findings',
    labelZh: '关键结论',
    labelEn: 'Key Findings',
    shortZh: '结论',
    shortEn: 'Findings',
    placeholderZh: '主要实验结果、消融发现或反直觉结论…',
    placeholderEn: 'Main results, ablations, or empirical takeaways…',
    defaultColor: 'sage',
    barVar: 'var(--hl-sage-bar)',
    tintVar: 'var(--hl-sage)',
  },
  limitations: {
    id: 'limitations',
    labelZh: '局限与空白',
    labelEn: 'Limitations & Gaps',
    shortZh: '局限',
    shortEn: 'Gaps',
    placeholderZh: '作者局限、失败场景、我自己课题可切入的空白…',
    placeholderEn: 'Weaknesses, assumptions, or gaps for your own work…',
    defaultColor: 'rose',
    barVar: 'var(--hl-rose-bar)',
    tintVar: 'var(--hl-rose)',
  },
};

export const PAPER_ROLE_ORDER: readonly Exclude<PaperRole, ''>[] = [
  'motivation',
  'baseline',
  'method',
  'dataset',
  'survey',
  'related',
];

export interface PaperRoleSpec {
  id: Exclude<PaperRole, ''>;
  labelZh: string;
  labelEn: string;
  bgVar: string;
  borderVar: string;
}

export const PAPER_ROLE_META: Record<Exclude<PaperRole, ''>, PaperRoleSpec> = {
  motivation: {
    id: 'motivation',
    labelZh: '动机',
    labelEn: 'Motivation',
    bgVar: 'var(--hl-rose)',
    borderVar: 'var(--hl-rose-bar)',
  },
  baseline: {
    id: 'baseline',
    labelZh: '基线',
    labelEn: 'Baseline',
    bgVar: 'var(--hl-amber)',
    borderVar: 'var(--hl-amber-bar)',
  },
  method: {
    id: 'method',
    labelZh: '方法参考',
    labelEn: 'Method',
    bgVar: 'var(--hl-slate)',
    borderVar: 'var(--hl-slate-bar)',
  },
  dataset: {
    id: 'dataset',
    labelZh: '数据集',
    labelEn: 'Dataset',
    bgVar: 'var(--hl-sage)',
    borderVar: 'var(--hl-sage-bar)',
  },
  survey: {
    id: 'survey',
    labelZh: '综述',
    labelEn: 'Survey',
    bgVar: 'var(--accent-soft)',
    borderVar: 'var(--accent)',
  },
  related: {
    id: 'related',
    labelZh: '相关工作',
    labelEn: 'Related',
    bgVar: 'var(--surface-subtle)',
    borderVar: 'var(--border-strong)',
  },
};

export function normalizeCard(card?: Partial<PaperCard> | null): PaperCard {
  return {
    role: card?.role ?? '',
    problem: card?.problem ?? '',
    method: card?.method ?? '',
    benchmarks: card?.benchmarks ?? '',
    findings: card?.findings ?? '',
    limitations: card?.limitations ?? '',
  };
}

export function cardFieldLabel(field: ActiveCardField, lang: LangId, short = false): string {
  const spec = CARD_FIELD_META[field];
  if (short) return lang === 'zh' ? spec.shortZh : spec.shortEn;
  return lang === 'zh' ? spec.labelZh : spec.labelEn;
}

export function paperRoleLabel(role: PaperRole, lang: LangId): string {
  if (!role) return '';
  const spec = PAPER_ROLE_META[role];
  return spec ? (lang === 'zh' ? spec.labelZh : spec.labelEn) : role;
}

export function countFilledCardFields(paper: Paper): number {
  const card = normalizeCard(paper.card);
  let count = 0;
  if (card.role) count += 1;
  if (paper.one_liner?.trim()) count += 1;
  for (const field of CARD_FIELD_ORDER) {
    if (card[field].trim() || (paper.card_evidence?.[field]?.length ?? 0) > 0) {
      count += 1;
    }
  }
  return count;
}

export function cardToMarkdownOutline(
  card: PaperCard,
  oneLiner: string,
  highlights: Highlight[],
  pageByBlock: Map<string, number>,
  lang: LangId,
): string {
  const zh = lang === 'zh';
  const lines: string[] = [zh ? '## 科研卡片汇总' : '## Research Card Summary', ''];
  if (card.role) {
    lines.push(`- **${zh ? '课题角色' : 'Role'}**：${paperRoleLabel(card.role, lang)}`);
  }
  if (oneLiner.trim()) {
    lines.push(`- **${zh ? '一句话定位' : 'One-liner'}**：${oneLiner.trim()}`);
  }
  if (lines.length > 2) lines.push('');
  for (const field of CARD_FIELD_ORDER) {
    const text = card[field].trim();
    const ev = highlights.filter((h) => h.card_field === field);
    if (!text && ev.length === 0) continue;
    lines.push(`### ${cardFieldLabel(field, lang)}`);
    if (text) lines.push(text);
    for (const h of ev) {
      const pageIdx = pageByBlock.get(h.block_id);
      const pageStr = pageIdx !== undefined ? ` (p.${pageIdx + 1})` : '';
      lines.push(`> ${h.quote.replace(/\s+/g, ' ').trim()}${pageStr}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}
