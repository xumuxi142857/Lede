import { describe, expect, it } from 'vitest';
import type { Paper } from '../../api/types';
import {
  escapeLatex,
  exportMatrixLatex,
  exportMatrixMarkdown,
  resolveMatrixCell,
  sanitizeMatrixColumns,
} from './matrixExport';

function samplePaper(overrides: Partial<Paper> = {}): Paper {
  return {
    id: 'p_1',
    title: 'PICTURE: Theory-of-Mind in LLMs',
    authors: ['Eojin Jeon', 'SangKeun Lee'],
    first_author: 'Eojin Jeon',
    second_author: 'SangKeun Lee',
    venue: 'Association for Computational Linguistics',
    venue_short: 'ACL',
    year: 2026,
    doi: '',
    arxiv_id: '',
    abstract: '',
    meta_sources: {},
    one_liner: 'Reveal lack of knowledge explicitly.',
    card: {
      role: 'baseline',
      problem: 'Event hiding | hurts reasoning\nacross turns',
      method: 'Explicit lack-of-knowledge CoT',
      benchmarks: 'ToMi, BigToM, FANToM',
      findings: '+7.3% average accuracy',
      limitations: '',
    },
    card_evidence: {
      problem: [],
      method: [],
      benchmarks: [],
      findings: [],
      limitations: [
        {
          id: 'h_1',
          paper_id: 'p_1',
          block_id: 'b_9',
          start_offset: 0,
          end_offset: 32,
          quote: 'Only tested on synthetic stories',
          color: 'rose',
          style: 'highlight',
          comment: '',
          card_field: 'limitations',
          created_at: '2026-12-25T00:00:00Z',
          updated_at: '2026-12-25T00:00:00Z',
        },
      ],
    },
    reading_status: 'reading',
    starred: false,
    star_level: 2,
    parse_status: 'ready',
    parse_progress: 100,
    parse_error_code: '',
    parse_error: '',
    page_count: 28,
    pdf_filename: 'P0_01_PICTURE_ACL2026.pdf',
    last_block_id: '',
    scroll_ratio: 0.4,
    note_md: '',
    is_sample: false,
    collection_ids: [],
    tags: ['ToM', 'Prompting'],
    created_at: '2026-12-25T00:00:00Z',
    updated_at: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

describe('matrixExport', () => {
  it('falls back to archived highlight quotes when a card summary is empty', () => {
    const p = samplePaper();
    const cell = resolveMatrixCell(p, 'limitations', 'zh');
    expect(cell.isQuoteFallback).toBe(true);
    expect(cell.text).toBe('Only tested on synthetic stories');
    expect(cell.evidence).toHaveLength(1);
  });

  it('escapes pipes and line breaks in Markdown comparison tables', () => {
    const md = exportMatrixMarkdown([samplePaper()], ['role', 'problem', 'limitations'], 'zh', 'poker-ToM');
    expect(md).toContain('## poker-ToM');
    expect(md).toContain('| 论文 | 课题角色 | 研究问题 | 局限与空白 |');
    expect(md).toContain('Event hiding \\| hurts reasoning<br>across turns');
    expect(md).toContain('Only tested on synthetic stories');
  });

  it('generates booktabs LaTeX table with escaped special characters', () => {
    expect(escapeLatex('Gain +7.3% & cost_1 #test')).toBe('Gain +7.3\\% \\& cost\\_1 \\#test');
    const tex = exportMatrixLatex([samplePaper()], ['method', 'findings'], 'en', 'ToM Comparison');
    expect(tex).toContain('\\toprule');
    expect(tex).toContain('\\bottomrule');
    expect(tex).toContain('\\cite{jeon2026picture}');
    expect(tex).toContain('+7.3\\% average accuracy');
  });

  it('sanitizes unknown matrix columns back to valid unique keys', () => {
    expect(sanitizeMatrixColumns(['bogus', 'method', 'method', 'limitations'])).toEqual(['method', 'limitations']);
    expect(sanitizeMatrixColumns([])).toEqual(['role', 'problem', 'method', 'benchmarks', 'findings', 'limitations']);
  });
});
