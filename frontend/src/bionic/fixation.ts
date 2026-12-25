import type { BionicPrefs, BionicPreset, ReadingFontId } from '../api/types';
import { acronymPrefix, hyphenParts } from './wordPattern';

export interface ReadingFontPreset {
  id: ReadingFontId;
  name: string;
  subZh: string;
  subEn: string;
  cssVar: string;
}

export const READING_FONT_PRESETS: readonly ReadingFontPreset[] = [
  { id: 'stix', name: 'STIX Two', subZh: 'LaTeX 学术衬线', subEn: 'Academic LaTeX', cssVar: 'var(--font-reading-stix)' },
  { id: 'literata', name: 'Literata', subZh: '书籍护眼衬线', subEn: 'Long-form book', cssVar: 'var(--font-reading-literata)' },
  { id: 'newsreader', name: 'Newsreader', subZh: '期刊杂志衬线', subEn: 'Editorial press', cssVar: 'var(--font-reading-newsreader)' },
  { id: 'source', name: 'Source Serif', subZh: '现代清晰衬线', subEn: 'Crisp modern', cssVar: 'var(--font-reading-source)' },
  { id: 'palatino', name: 'Palatino', subZh: '古典宽体衬线', subEn: 'Classic wide', cssVar: 'var(--font-reading-palatino)' },
  { id: 'inter', name: 'Inter', subZh: '极简无衬线', subEn: 'Clean sans', cssVar: 'var(--font-reading-sans)' },
];

const LEGACY_FONT_MAP: Record<string, ReadingFontId> = {
  serif: 'newsreader',
  paper: 'stix',
  latex: 'stix',
  cambria: 'source',
  sans: 'inter',
  humanist: 'inter',
};

// A single local family only. Do not accept CSS lists, escapes or URLs from
// either the text field or imported preferences. Keep legacy IDs unchanged.
export function localFontId(input: string): `local:${string}` | null {
  const name = input.trim().normalize('NFC');
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'&+\-]{0,109}$/u.test(name)) return null;
  return `local:${name}`;
}

export function resolveReadingFont(id: string | undefined): ReadingFontPreset {
  if (!id || typeof id !== 'string') return READING_FONT_PRESETS[0];
  if (id.startsWith('local:')) {
    const safeId = localFontId(id.slice(6));
    if (!safeId) return READING_FONT_PRESETS[0];
    const name = safeId.slice(6);
    return {
      id: safeId, name, subZh: '本机字体', subEn: 'Local font',
      cssVar: `"${name}", var(--font-reading-stix)`,
    };
  }
  const mapped = LEGACY_FONT_MAP[id] ?? id;
  return READING_FONT_PRESETS.find((f) => f.id === mapped) ?? READING_FONT_PRESETS[0];
}

export const BIONIC_PREFS_VERSION = 3;

export const PRESET_RATIOS: Record<
  Exclude<BionicPreset, 'off'>,
  { ratio: number; tailOpacity: number; minLetters: number; stroke: number; ink: number }
> = {
  light: { ratio: 0.28, tailOpacity: 0.96, minLetters: 8, stroke: 0.014, ink: 48 },
  medium: { ratio: 0.36, tailOpacity: 0.93, minLetters: 6, stroke: 0.023, ink: 79 },
  heavy: { ratio: 0.46, tailOpacity: 0.87, minLetters: 2, stroke: 0.036, ink: 100 },
};

// Scale the outline in em. Glyph advances stay the same, even with non-variable fonts.
const FONT_STROKE: Record<string, number> = {
  stix: 1, literata: 0.91, newsreader: 1.04, source: 0.96, palatino: 0.94, inter: 0.88,
};

export function emphasisStyle(prefs: BionicPrefs) {
  const font = resolveReadingFont(prefs.fontFamily);
  const preset = prefs.preset === 'off' ? prefs.lastActivePreset : prefs.preset;
  const profile = PRESET_RATIOS[preset] ?? PRESET_RATIOS.medium;
  const stroke = profile.stroke * (FONT_STROKE[font.id] ?? 0.94);
  return {
    '--reader-font': font.cssVar,
    '--bionic-stroke': stroke.toFixed(4) + 'em',
    '--bionic-ink-pct': profile.ink + '%',
    '--bionic-tail-pct': Math.round(Math.max(0.76, Math.min(1, prefs.tailOpacity)) * 100) + '%',
  };
}

export const DEFAULT_BIONIC_PREFS: BionicPrefs = {
  version: BIONIC_PREFS_VERSION,
  preset: 'medium',
  lastActivePreset: 'medium',
  ratio: 0.36,
  tailOpacity: 0.93,
  skipStopwords: true,
  skipAcronyms: true,
  fontFamily: 'stix',
  columns: 'single',
  textAlign: 'auto',
  fontSize: 18,
  lineHeight: 1.7,
  measure: 66,
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can', 'do',
  'for', 'from', 'had', 'has', 'have', 'he', 'in', 'into', 'is', 'it', 'its',
  'may', 'of', 'on', 'or', 'our', 'she', 'so', 'such', 'than', 'that', 'the',
  'their', 'them', 'these', 'they', 'this', 'those', 'to', 'was', 'we', 'were',
  'which', 'who', 'will', 'with',
]);

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function splitGraphemes(input: string): string[] {
  if (!graphemeSegmenter) return Array.from(input);
  const out: string[] = [];
  for (const part of graphemeSegmenter.segment(input)) out.push(part.segment);
  return out;
}

export interface FixationPiece {
  text: string;
  lead: boolean;
  start: number;
  end: number;
}

export interface FixationOptions {
  preset?: BionicPreset;
  ratio: number;
  skipStopwords: boolean;
  skipAcronyms: boolean;
}

// Assets and citations are separate inline nodes. Preserve textual math identifiers too.
export function isMathIdentifier(text: string, token: { start: number; end: number; text: string }) {
  const before = text[token.start - 1];
  const after = text[token.end];
  return before === '\\' || before === '_' || before === '^' || after === '_' || after === '^' ||
    (after === '(' && /^(?:sin|cos|tan|log|exp|min|max|argmax|argmin|softmax|sqrt|sigmoid|relu|norm)$/i.test(token.text));
}

function leadGraphemeCount(length: number, ratio: number): number {
  if (length <= 1) return 0;
  if (length === 2) return 1;
  if (length === 3) return ratio >= 0.52 ? 2 : 1;
  const clamped = Math.max(0.22, Math.min(0.68, ratio));
  // Gentle diminishing emphasis keeps long academic terms readable without overwhelming trailing stems.
  const curved = Math.round(Math.pow(length, 0.92) * clamped + 0.2);
  return Math.max(1, Math.min(length - 1, curved));
}

/**
 * Split a Latin word (supporting hyphens and apostrophe contractions) into bold-lead and soft-tail pieces.
 * Concatenating all returned piece.text strings always equals the exact original word.
 */
export function splitWordFixation(
  word: string,
  baseOffset: number,
  options: FixationOptions,
): FixationPiece[] {
  const plain = () => [{ text: word, lead: false, start: baseOffset, end: baseOffset + word.length }];
  if (options.preset === 'off') return plain();
  const acronym = acronymPrefix.test(word) || /\p{Ll}\p{M}*\p{Lu}|\p{Lu}{2,}\p{Ll}/u.test(word);
  if (options.skipAcronyms && acronym) {
    return plain();
  }

  const stem = word.split(/['’]/, 1)[0];
  const parts = stem.split(hyphenParts);
  const common = parts.length === 1 && !acronym && STOPWORDS.has(stem.toLowerCase());
  if (common && options.skipStopwords) return plain();

  // Count the entire compound, but emphasize just one prefix. Explicitly enabled
  // stopwords and acronyms should still respond even when they are short.
  const minLetters = PRESET_RATIOS[options.preset ?? 'heavy'].minLetters;
  const letters = parts.length === 1 ? stem : parts.filter((p, i) => i % 2 === 0 && !/^\d/.test(p)).join('');
  const length = /^[a-z]+$/i.test(letters) ? letters.length : splitGraphemes(letters).length;
  if (!common && !acronym && length < minLetters) return plain();

  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const start = offset;
    offset += part.length;
    if (!part || i % 2 || /^\d/.test(part)) continue;
    if (options.skipAcronyms && acronymPrefix.test(part)) continue;
    if (parts.length > 1 && options.skipStopwords && STOPWORDS.has(part.toLowerCase())) continue;
    const graphemes = /^[a-z]+$/i.test(part) ? part.split('') : splitGraphemes(part);
    const count = leadGraphemeCount(graphemes.length, options.ratio);
    if (!count) continue;
    const end = start + graphemes.slice(0, count).join('').length;
    const pieces: FixationPiece[] = [];
    if (start) pieces.push({ text: word.slice(0, start), lead: false, start: baseOffset, end: baseOffset + start });
    pieces.push({ text: word.slice(start, end), lead: true, start: baseOffset + start, end: baseOffset + end });
    pieces.push({ text: word.slice(end), lead: false, start: baseOffset + end, end: baseOffset + word.length });
    return pieces;
  }
  return plain();
}
