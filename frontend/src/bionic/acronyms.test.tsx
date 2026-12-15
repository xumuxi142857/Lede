import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BionicText } from '../components/reader/BionicText';
import { DEFAULT_BIONIC_PREFS, splitWordFixation } from './fixation';
import { tokenizeTextRun } from './tokenizer';

function renderText(text: string, skipAcronyms: boolean, marked = false) {
  return renderToStaticMarkup(
    <BionicText
      paperId="paper"
      blockId="p1"
      text={text}
      bionicEnabled
      fixation={{ ...DEFAULT_BIONIC_PREFS, skipAcronyms }}
      knownRefs={new Set(['1'])}
      highlights={marked ? [{ id: 'high', start: 1, end: 3, color: 'sage' }] : []}
      vocabs={marked ? [{ id: 'word', start: 0, end: 3, meaning: 'example' }] : []}
      onWordClick={() => {}}
      onSentenceShiftClick={() => {}}
      onCitationInteract={() => {}}
      wasDragged={() => false}
    />,
  );
}

describe('acronym emphasis across tokenization, inline parsing and React rendering', () => {
  it.each([
    'LLM', 'LLMs', 'LLM’s', 'LLM-based', 'LLM‑based', 'MSA', 'GPT-4', 'GPT-4o', 'GPT4',
    'ChatGPT', 'ImageNet', 'ResNet-50', 'OpenAI', 'LaTeX', 'iPhone', 'RoBERTa', 'LLaMA',
    'GPT-4.1-based', 'CMU-MOSI', 'ＬＬＭ', 'ÉCO', 'IT', 'AS',
  ])('keeps the entire token %s regular only when skipping acronyms', (term) => {
    expect(tokenizeTextRun(term, 11)).toEqual([{ kind: 'word', text: term, start: 11, end: 11 + term.length }]);
    const skipped = renderText(term, true);
    expect(skipped).not.toContain('b-lead');
    expect(skipped.match(/b-tail/g)).toHaveLength(1);
    expect(skipped.replace(/<[^>]+>/g, '')).toBe(term);
    const emphasized = renderText(term, false);
    expect(emphasized).toContain('b-lead');
    expect(emphasized.replace(/<[^>]+>/g, '')).toBe(term);
  });

  it('keeps saved words, formulas and variables free of overlapping emphasis', () => {
    const saved = renderText('calibration', true, true);
    expect(saved).not.toContain('b-lead');
    expect(saved).toContain('lede-vocab-mark');
    expect(saved).toContain('lede-hl-sage');
    expect(renderText('softmax(x) + hidden_state + [[INLINE_IMG:math.png|20|22]]', true)).not.toContain('b-lead');
  });

  it('preserves ranges on either side of a citation and inside a decorated acronym', () => {
    const markup = renderText('LLM[1] GPT-4', true, true);
    expect(markup).not.toContain('b-lead');
    expect(markup).toContain('data-hl-id="high"');
    expect(markup).toContain('data-vocab-id="word"');
    expect(markup).toContain('lede-cite');
    expect(markup).toContain('data-os="7" data-oe="12"');
    expect(markup.replace(/<[^>]+>/g, '')).toBe('LLM[1] GPT-4');
  });

  it('distinguishes ordinary prose and compounds from model names', () => {
    for (const term of ['Layers', 'language', 'modality-invariant']) {
      expect(renderText(term, true)).toContain('b-lead');
    }
    expect(renderText('It is the', false)).not.toContain('b-lead');
    expect(splitWordFixation('pre-LLM', 0, DEFAULT_BIONIC_PREFS).filter((p) => p.lead)).toHaveLength(1);
  });
});
