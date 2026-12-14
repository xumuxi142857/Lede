import { describe, expect, it } from 'vitest';
import { splitWordFixation } from './fixation';
import { expandCitationKeys, extractCaptionFigureKey, parseInlineNodes } from './inlineParser';
import { mergeRangeDecorations } from './segmentMerger';
import { findSentenceAtOffset, tokenizeTextRun } from './tokenizer';

describe('inlineParser', () => {
  it('splits inline formula images and known citations with contiguous UTF-16 offsets', () => {
    const text = 'We adopt [[INLINE_IMG:p1-if1.png|30|14]] from [1, 3-5] with tensor [0, 1].';
    const known = new Set(['1', '3', '4', '5']);
    const nodes = parseInlineNodes(text, known);

    expect(nodes.map((n) => n.kind)).toEqual(['text', 'inline_img', 'text', 'citation', 'text']);
    expect(nodes[0].start).toBe(0);
    for (let i = 1; i < nodes.length; i++) {
      expect(nodes[i].start).toBe(nodes[i - 1].end);
    }
    expect(nodes[nodes.length - 1].end).toBe(text.length);
    const cite = nodes[3];
    if (cite.kind === 'citation') {
      expect(cite.keys).toEqual(['1', '3', '4', '5']);
    }
    expect(expandCitationKeys('2, 4–6')).toEqual(['2', '4', '5', '6']);
  });

  it('detects Figure/Table/Algorithm mentions only when present in knownFigures', () => {
    expect(extractCaptionFigureKey('Figure 2: Overview of gating architecture.')).toBe('fig:2');
    expect(extractCaptionFigureKey('Table 1: Main metrics on CMU-MOSI.')).toBe('table:1');
    expect(extractCaptionFigureKey('Algorithm 3: Adaptive routing.')).toBe('alg:3');

    const text = 'As shown in Fig. 2 and Table 1, unlike Figure 99, Algorithm 3 converges.';
    const knownFigs = new Set(['fig:2', 'table:1', 'alg:3']);
    const nodes = parseInlineNodes(text, new Set(), knownFigs);
    const figRefs = nodes.filter((n) => n.kind === 'figref');
    expect(figRefs.map((n) => (n.kind === 'figref' ? n.figKey : ''))).toEqual(['fig:2', 'table:1', 'alg:3']);
    expect(nodes[0].start).toBe(0);
    for (let i = 1; i < nodes.length; i++) {
      expect(nodes[i].start).toBe(nodes[i - 1].end);
    }
    expect(nodes[nodes.length - 1].end).toBe(text.length);
  });
});

describe('fixation engine', () => {
  it('bolds hyphenated compounds per sub-word and preserves contractions losslessly', () => {
    const word = 'modality-invariant';
    const pieces = splitWordFixation(word, 10, { ratio: 0.44, skipStopwords: false, skipAcronyms: true });
    expect(pieces.map((p) => p.text).join('')).toBe(word);
    expect(pieces.filter((p) => p.lead).length).toBe(2);

    const contraction = "model's";
    const cPieces = splitWordFixation(contraction, 0, { ratio: 0.44, skipStopwords: false, skipAcronyms: true });
    expect(cPieces.map((p) => p.text).join('')).toBe(contraction);
    expect(cPieces[cPieces.length - 1].text.endsWith("'s")).toBe(true);
    expect(cPieces[cPieces.length - 1].lead).toBe(false);
  });

  it('respects skipStopwords, skipAcronyms, and combining marks', () => {
    const stop = splitWordFixation('the', 0, { ratio: 0.44, skipStopwords: true, skipAcronyms: true });
    expect(stop.every((p) => !p.lead)).toBe(true);

    const acro = splitWordFixation('LLMs', 0, { ratio: 0.44, skipStopwords: false, skipAcronyms: true });
    expect(acro.every((p) => !p.lead)).toBe(true);

    const accented = 'naïve';
    const aPieces = splitWordFixation(accented, 0, { ratio: 0.44, skipStopwords: false, skipAcronyms: true });
    expect(aPieces.map((p) => p.text).join('')).toBe(accented);
    expect(aPieces.some((p) => p.lead)).toBe(true);
  });
});

describe('tokenizer & segmentMerger', () => {
  it('leaves raised footnotes out of lookup context without shifting later words', () => {
    const text = 'Future LRMs.12 Next result is 4.1.';
    const offsets = new Set([text.indexOf('12')]);
    const first = findSentenceAtOffset(text, 4, offsets);
    expect(first.cleanText).toBe('Future LRMs.');
    const second = findSentenceAtOffset(text, text.indexOf('result'), offsets);
    expect(second.cleanText).toBe('Next result is 4.1.');
    expect(text.slice(second.start, second.end)).toBe(second.cleanText);
  });

  it('reconstructs tokenized runs without loss and avoids breaking on abbreviations', () => {
    const line = 'See Fig. 1 and et al. [2] for 0.871 MAE results at https://example.org.';
    const tokens = tokenizeTextRun(line, 0);
    expect(tokens.map((t) => t.text).join('')).toBe(line);
    expect(tokens.some((t) => t.kind === 'url')).toBe(true);
    expect(tokens.some((t) => t.kind === 'number' && t.text === '0.871')).toBe(true);

    const para = 'See Fig. 1 (e.g., audio) with 0.871 MAE. Next sentence begins here.';
    const first = findSentenceAtOffset(para, 18);
    expect(first.cleanText).toBe('See Fig. 1 (e.g., audio) with 0.871 MAE.');
  });

  it('partitions overlapping highlights and vocabulary marks losslessly', () => {
    const word = 'representation';
    const slices = mergeRangeDecorations(
      word,
      10,
      [{ id: 'h1', start: 8, end: 18, color: 'amber' }],
      [{ id: 'v1', start: 10, end: 24, meaning: '表征' }],
    );
    expect(slices.map((s) => s.text).join('')).toBe(word);
    expect(slices).toHaveLength(2);
    expect(slices[0]).toMatchObject({ highlightColor: 'amber', vocabId: 'v1' });
    expect(slices[1]).toMatchObject({ highlightColor: undefined, vocabId: 'v1' });
  });
});

it('keeps line style and color on either side of an overlapping word or annotation', () => {
  const slices = mergeRangeDecorations('a long word', 0, [
    { id: 'first', color: 'sage', style: 'wavy', start: 0, end: 11 },
    { id: 'second', color: 'rose', style: 'underline', start: 2, end: 6 },
  ], [{ id: 'word', start: 2, end: 6, meaning: '长' }]);
  expect(slices.map(s => s.highlightStyle)).toEqual(['wavy', 'underline', 'wavy']);
  expect(slices[1]).toMatchObject({ text: 'long', highlightColor: 'rose', vocabId: 'word' });
  expect(slices.map(s => s.text).join('')).toBe('a long word');
});
