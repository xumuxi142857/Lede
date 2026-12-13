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
  { id: 'stix', name: 'STIX Two', subZh: '紧凑衬线', subEn: 'Compact serif', cssVar: 'var(--font-reading-stix)' },
  { id: 'literata', name: 'Literata', subZh: '书籍衬线', subEn: 'Book serif', cssVar: 'var(--font-reading-literata)' },
  { id: 'newsreader', name: 'Newsreader', subZh: '报刊衬线', subEn: 'Editorial serif', cssVar: 'var(--font-reading-newsreader)' },
  { id: 'source', name: 'Source Serif', subZh: '现代衬线', subEn: 'Modern serif', cssVar: 'var(--font-reading-source)' },
  { id: 'palatino', name: 'Palatino', subZh: '宽体衬线', subEn: 'Wide serif', cssVar: 'var(--font-reading-palatino)' },
  { id: 'inter', name: 'Inter', subZh: '无衬线', subEn: 'Sans serif', cssVar: 'var(--font-reading-sans)' },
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
  { ratio: number; tailOpacity: number; weight: number }
> = {
  light: { ratio: 0.28, tailOpacity: 0.96, weight: 550 },
  medium: { ratio: 0.36, tailOpacity: 0.93, weight: 585 },
  heavy: { ratio: 0.46, tailOpacity: 0.87, weight: 645 },
};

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
  ratio: number;
  skipStopwords: boolean;
  skipAcronyms: boolean;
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
  // Treat an initial acronym and its suffix as one unit, including in
  // LLM-based and GPT-4. Uppercase IT and AS obey the acronym switch alone.
  const startsWithAcronym = acronymPrefix.test(word);
  if (options.skipAcronyms && startsWithAcronym) {
    return [{ text: word, lead: false, start: baseOffset, end: baseOffset + word.length }];
  }

  const parts = word.split(hyphenParts);
  const pieces: FixationPiece[] = [];
  let cursor = baseOffset;

  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!part) continue;
    if (index % 2 || /^\d/.test(part)) {
      pieces.push({ text: part, lead: false, start: cursor, end: cursor + part.length });
      cursor += part.length;
      continue;
    }

    const apostropheIdx = part.search(/['’]/);
    const stem = apostropheIdx > 0 ? part.slice(0, apostropheIdx) : part;
    const suffix = apostropheIdx > 0 ? part.slice(apostropheIdx) : '';

    if (
      (options.skipAcronyms && index > 0 && acronymPrefix.test(stem)) ||
      (options.skipStopwords && !startsWithAcronym && parts.length === 1 && STOPWORDS.has(stem.toLowerCase()))
    ) {
      pieces.push({ text: part, lead: false, start: cursor, end: cursor + part.length });
      cursor += part.length;
      continue;
    }

    const graphemes = splitGraphemes(stem);
    const leadCount = leadGraphemeCount(graphemes.length, options.ratio);
    if (leadCount <= 0) {
      pieces.push({ text: part, lead: false, start: cursor, end: cursor + part.length });
      cursor += part.length;
      continue;
    }

    const leadText = graphemes.slice(0, leadCount).join('');
    const tailText = graphemes.slice(leadCount).join('') + suffix;
    pieces.push({ text: leadText, lead: true, start: cursor, end: cursor + leadText.length });
    if (tailText) {
      pieces.push({
        text: tailText,
        lead: false,
        start: cursor + leadText.length,
        end: cursor + part.length,
      });
    }
    cursor += part.length;
  }

  return pieces;
}
