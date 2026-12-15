import { describe, expect, it } from 'vitest';
import { DEFAULT_BIONIC_PREFS, PRESET_RATIOS, READING_FONT_PRESETS, emphasisStyle, splitWordFixation } from './fixation';

const levels = ['light', 'medium', 'heavy'] as const;

describe('emphasis density', () => {
  it('progressively includes more words as well as longer prefixes', () => {
    const result = levels.map(preset => ['and', 'data', 'signals', 'distribution'].map(word =>
      splitWordFixation(word, 0, { ...DEFAULT_BIONIC_PREFS, preset, ...PRESET_RATIOS[preset] })
        .filter(p => p.lead).map(p => p.text).join('')));
    expect(result.map(words => words.filter(Boolean).length)).toEqual([1, 2, 3]);
    expect(result.map(words => words[0])).toEqual(['', '', '']);
    expect(result[0][3].length).toBeLessThan(result[1][3].length);
    expect(result[1][3].length).toBeLessThan(result[2][3].length);
  });

  it.each(['state-of-the-art', 'word‑by‑word', 'non-LLM', 'pre-LLM', 'naïveté', 'e\u0301valuation', 'reader’s'])(
    'preserves UTF-16 selection offsets for %s', word => {
      for (const preset of levels) {
        const pieces = splitWordFixation(word, 15, { ...DEFAULT_BIONIC_PREFS, preset });
        expect(pieces.filter(p => p.lead).length).toBeLessThanOrEqual(1);
        expect(pieces.map(p => p.text).join('')).toBe(word);
        let offset = 15;
        for (const p of pieces) {
          expect(p.start).toBe(offset);
          expect(p.end).toBe(offset += p.text.length);
        }
      }
    });

  it('leaves plain text unchanged and honors explicit switches', () => {
    expect(splitWordFixation('conversational', 0, { ...DEFAULT_BIONIC_PREFS, preset: 'off' })[0].lead).toBe(false);
    expect(splitWordFixation('the', 0, { ...DEFAULT_BIONIC_PREFS, skipStopwords: false })[0].lead).toBe(true);
    expect(splitWordFixation('LLM', 0, { ...DEFAULT_BIONIC_PREFS, skipAcronyms: false })[0].lead).toBe(true);
  });

  it('scales visual weight for every font without changing the font used to measure text', () => {
    for (const font of [...READING_FONT_PRESETS.map(f => f.id), 'local:Arial' as const]) {
      const styles = levels.map(preset => emphasisStyle({ ...DEFAULT_BIONIC_PREFS, fontFamily: font, preset }));
      const widths = styles.map(s => parseFloat(s['--bionic-stroke']));
      expect(widths[0]).toBeGreaterThan(0);
      expect(widths[0]).toBeLessThan(widths[1]);
      expect(widths[1]).toBeLessThan(widths[2]);
      expect(new Set(styles.map(s => s['--reader-font'])).size).toBe(1);
    }
  });
});
