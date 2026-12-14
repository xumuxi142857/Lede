import { describe, expect, it } from 'vitest';
import type { PaperBlock } from '../../api/types';
import { affiliationStart, bylineIds, pageFootnotes, pageStarts, pageSuperscripts } from './paperLayout';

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
});
