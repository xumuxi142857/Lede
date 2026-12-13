import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { getMessages, I18nContext } from '../../i18n';
import { PaperTones } from './PaperTones';
import {
  PAPER_COLORS, PRESET_TONES, colorHex, contrast, fixContrast, minimumTail, normalizeColors,
  paletteVariables, parseCustomColors, readable, toneMode, validTheme,
} from './paperPalette';

describe('paper presets', () => {
  it('retains legacy choices and rejects inherited keys', () => {
    for (const id of PRESET_TONES) expect(validTheme(id)).toBe(id);
    expect(validTheme('custom')).toBe('custom');
    expect(validTheme(null)).toBe('editorial');
    expect(validTheme('constructor')).toBe('editorial');
    expect(validTheme('toString')).toBe('editorial');
  });

  it('keeps all eight swatches legible and sets light or dark mode', () => {
    expect(PRESET_TONES.length).toBeGreaterThanOrEqual(8);
    for (const id of PRESET_TONES) {
      const colors = PAPER_COLORS[id];
      expect(readable(colors)).toBe(true);
      expect(toneMode(colors)).toBe(['graphite', 'midnight', 'umber'].includes(id) ? 'dark' : 'light');
    }
  });

  it('fits the sidebar in four buttons and shows the currently selected color', () => {
    const compact = renderToStaticMarkup(<PaperTones compact theme="blush" onChange={() => {}} />);
    expect(compact.match(/data-tone=/g)).toHaveLength(4);
    expect(compact).toContain('data-tone="blush"');
    expect(compact).toContain('浅绯');
    const full = renderToStaticMarkup(
      <I18nContext.Provider value={{ lang: 'en', t: getMessages('en'), setLang: () => {} }}>
        <PaperTones theme="umber" onChange={() => {}} />
      </I18nContext.Provider>,
    );
    expect(full.match(/data-tone=/g)).toHaveLength(8);
    expect(full).toContain('Umber');
    expect(full).toContain('Customize colors');
  });
});

describe('custom paper validation and palette generation', () => {
  it('only accepts opaque hex values from the editor and storage', () => {
    expect(colorHex(' #f0C ')).toBe('#ff00cc');
    expect(colorHex('00DFE2')).toBe('#00dfe2');
    for (const bad of [null, ['#abc'], 'fff0', 'var(--ink)', '#123456; color:red', '#12345678']) {
      expect(colorHex(bad)).toBeNull();
    }
    expect(normalizeColors({ paper: '#fff', ink: '#123' })).toBeNull();
    for (const raw of ['{', 'false', null, '{"paper":"fff","ink":"fff","accent":"333"}']) {
      expect(parseCustomColors(raw)).toBeNull();
    }
    expect(parseCustomColors(JSON.stringify(PAPER_COLORS.umber))).toEqual(PAPER_COLORS.umber);
  });

  it('corrects only the unsafe color and retains the selected paper', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
    const input = { paper: '#f8f3ed', ink: '#172335', accent: '#f8f0df' };
    expect(readable(input)).toBe(false);
    const next = fixContrast(input);
    expect(next.paper).toBe(input.paper);
    expect(next.ink).toBe(input.ink);
    expect(readable(next)).toBe(true);
    expect(minimumTail('#000000', '#ffffff')).toBe(76);
    expect(minimumTail('#767676', '#ffffff')).toBe(100);
  });

  it('preserves exact primary colors while deriving legible UI text and buttons', () => {
    const samples = ['#012345', '#ffffff', '#777777', '#606060', '#c2518d', '#00ee33', '#fa3a00'];
    for (const paper of samples) {
      const safe = fixContrast({ paper, ink: paper, accent: paper });
      expect(readable(safe)).toBe(true);
      const vars = paletteVariables(safe);
      expect(vars['--paper']).toBe(paper);
      expect(vars['--accent']).toBe(safe.accent);
      expect(vars['--ink']).toBe(safe.ink);
      expect(contrast(vars['--accent-contrast'], safe.accent)).toBeGreaterThanOrEqual(4.5);
      for (const layer of ['--shell', '--surface', '--surface-subtle', '--elevated']) {
        for (const text of ['--ink', '--ink-secondary', '--ink-muted', '--accent']) {
          expect(contrast(vars[layer], vars[text])).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('preserves UI contrast across the full middle-gray range', () => {
    for (const paper of ['#747474', '#757575', '#767676', '#777777', '#787878']) {
      for (const ink of ['#000000', '#ffffff']) {
        const safe = fixContrast({ paper, ink, accent: ink });
        const vars = paletteVariables(safe);
        for (const layer of ['--shell', '--shell-hover', '--surface', '--surface-subtle', '--elevated']) {
          for (const text of ['--ink-secondary', '--ink-muted', '--ink-faint', '--warn', '--danger']) {
            expect(contrast(vars[layer], vars[text])).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });
});
