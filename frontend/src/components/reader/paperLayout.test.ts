import { describe, expect, it } from 'vitest';
import type { PaperBlock } from '../../api/types';
import {
  affiliationStart,
  bylineIds,
  groupSpreadFlow,
  pageFootnotes,
  pageStarts,
  pageSuperscripts,
  resolvePaperTocTarget,
} from './paperLayout';

function block(text: string, type: PaperBlock['type'] = 'paragraph', page_idx = 0): PaperBlock {
  return { id: text, text, type, page_idx, section: type === 'reference' ? 'references' : 'body', bbox: [120, 150, 890, 200] };
}

describe('reader layout for parsed and previously saved papers', () => {
  it('folds an affiliation only after identified authors and keeps the original offsets', () => {
    const b = block('Alice Wang 1, Bob Li2 1 State University');
    expect(b.text.slice(0, affiliationStart(b.text))).toBe('Alice Wang 1, Bob Li2');
    expect(pageSuperscripts([b], bylineIds([b])).get(b.id)?.has(11)).toBe(true);
    expect(affiliationStart('Alice Wang1 2 Bob Li')).toBeUndefined();
  });

  it('never guesses between ambiguous note references', () => {
    const notes = pageFootnotes([block('1 A', 'footnote'), block('1 B', 'footnote'), block('2 C', 'footnote')]);
    expect(notes.get('1')).toBeFalsy();
    expect(notes.get('2')).toBe('2 C');
  });
  it('keeps the byline plain without affecting an abstract or later affiliations', () => {
    const blocks = [
      block('Paper', 'title'), block('Alice Wang1, Bob Li2'), block('Department of Computer Science'),
      block('bob@example.com'), block('Abstract', 'heading'), block('Our results', 'abstract'),
      block('University of Chicago'), block('Lab', 'paragraph', 1),
    ];
    expect([...bylineIds(blocks)]).toEqual(['Alice Wang1, Bob Li2', 'Department of Computer Science', 'bob@example.com']);
  });

  it('ignores missing front matter and unlabelled body text', () => {
    expect(bylineIds([block('Introduction', 'heading'), block('We study inference.')]).size).toBe(0);
    expect(bylineIds([block('Paper', 'title'), block('Abstract We study inference.')]).size).toBe(0);
    expect(bylineIds([block('Paper', 'title'), block('We study inference.')]).size).toBe(0);
  });

  it('requires evidence for a cached superscript and preserves decimal and figure numbers', () => {
    const b = block('GPT-4.1 and Fig.1 from Table 4.1. Future LRMs.1', 'abstract');
    expect(pageSuperscripts([b]).size).toBe(0);
    const refs = pageSuperscripts([b, block('1 https://example.org', 'footnote')]);
    expect([...refs.get(b.id)!]).toEqual([b.text.length - 1]);
    const raised = { ...block('Evidence.12'), raised_offsets: [9] };
    expect(pageSuperscripts([raised]).get(raised.id)?.has(9)).toBe(true);
  });

  it('separates cached author markers from the following affiliation', () => {
    const b = block('Alice Wang1,2 1 University');
    const offsets = pageSuperscripts([b], bylineIds([b])).get(b.id);
    expect([...offsets!]).toEqual([10, 14]);
  });

  it('navigates unique source pages including collapsed references and skips missing pages', () => {
    const targets = pageStarts([block('first'), block('last', 'paragraph', 4)],
      [block('ref a', 'reference', 2), block('ref b', 'reference', 2), block('ref c', 'reference', 4)]);
    expect(targets.map(b => b.id)).toEqual(['first', 'ref a', 'last']);
  });

  it('groups consecutive callout_group blocks into one card while preserving surrounding blocks', () => {
    const b1 = block('intro');
    const c1: PaperBlock = { ...block('Key Difference', 'heading'), callout_group: 'p3-c1', callout_role: 'title' };
    const c2: PaperBlock = { ...block('Point A', 'list_item'), callout_group: 'p3-c1', list_marker: '•' };
    const c3: PaperBlock = { ...block('Point B', 'list_item'), callout_group: 'p3-c1', list_marker: '•' };
    const b2 = block('after');
    const units = groupSpreadFlow([b1, c1, c2, c3, b2]);
    expect(units.map(u => u.kind)).toEqual(['block', 'callout', 'block']);
    if (units[1].kind === 'callout') {
      expect(units[1].groupId).toBe('p3-c1');
      expect(units[1].blocks.map(b => b.id)).toEqual(['Key Difference', 'Point A', 'Point B']);
    }
  });

  it('resolves in-paper TOC entries to headings, run-in subsections, or printed pages', () => {
    const tocItems = [
      { block_id: 'p2-b3', level: 1, text: 'I. INTRODUCTION', page_idx: 1 },
      { block_id: 'p3-b11', level: 2, text: 'A. Text-based EE', page_idx: 2 },
    ];
    const runIn = block('1) Trigger Detection & Typing: Foundational task.', 'paragraph', 2);
    const p5Start = block('Page 5 intro', 'paragraph', 4);
    expect(
      resolvePaperTocTarget({ label: 'II-A', title: 'Text-based EE', page: '3', level: 1 }, tocItems, [p5Start], [runIn]),
    ).toEqual({ blockId: 'p3-b11' });
    expect(
      resolvePaperTocTarget({ label: 'II-A1', title: 'Trigger Detection & Typing', page: '3', level: 2 }, tocItems, [p5Start], [runIn]),
    ).toEqual({ blockId: runIn.id });
    expect(
      resolvePaperTocTarget({ label: 'X', title: 'Conclusion', page: '5', level: 0 }, tocItems, [p5Start], [runIn]),
    ).toEqual({ blockId: p5Start.id });
  });
});
