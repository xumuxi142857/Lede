import type { BionicPrefs, BionicPreset, ReadingFontId } from '../api/types';

export interface ReadingFontPreset {
  id: ReadingFontId;
  name: string;
  subZh: string;
  subEn: string;
  cssVar: string;
}

export const READING_FONT_PRESETS: readonly ReadingFontPreset[] = [
  { id: 'paper', name: 'Georgia', subZh: '期刊衬线', subEn: 'Editorial serif', cssVar: 'var(--font-reading-serif)' },
  { id: 'latex', name: 'Times / STIX', subZh: 'LaTeX 顶会', subEn: 'Classic journal', cssVar: 'var(--font-reading-latex)' },
  { id: 'palatino', name: 'Palatino', subZh: '古典书卷', subEn: 'Book / thesis', cssVar: 'var(--font-reading-palatino)' },
  { id: 'cambria', name: 'Cambria', subZh: '锐利屏显', subEn: 'Crisp screen', cssVar: 'var(--font-reading-cambria)' },
  { id: 'sans', name: 'Inter / UI', subZh: '现代无衬线', subEn: 'Modern sans', cssVar: 'var(--font-reading-sans)' },
  { id: 'humanist', name: 'Calibri', subZh: '柔和扫读', subEn: 'Humanist sans', cssVar: 'var(--font-reading-humanist)' },
];

export function resolveReadingFont(id: string | undefined): ReadingFontPreset {
  if (id === 'serif') return READING_FONT_PRESETS[0];
  return READING_FONT_PRESETS.find((f) => f.id === id) ?? READING_FONT_PRESETS[0];
}

export const PRESET_RATIOS: Record<Exclude<BionicPreset, 'off'>, { ratio: number; tailOpacity: number }> = {
  light: { ratio: 0.34, tailOpacity: 0.86 },
  medium: { ratio: 0.44, tailOpacity: 0.78 },
  heavy: { ratio: 0.56, tailOpacity: 0.68 },
};

export const DEFAULT_BIONIC_PREFS: BionicPrefs = {
  preset: 'medium',
  lastActivePreset: 'medium',
  ratio: 0.44,
  tailOpacity: 0.78,
  skipStopwords: false,
  skipAcronyms: true,
  fontFamily: 'paper',
  fontSize: 18,
  lineHeight: 1.82,
  measure: 68,
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has',
  'have', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'our', 'she',
  'that', 'the', 'their', 'they', 'this', 'to', 'was', 'we', 'were', 'will', 'with',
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

function isAcronym(part: string): boolean {
  return /^[A-Z]{2,}s?$/.test(part);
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
  const lower = word.toLowerCase();
  if (options.skipStopwords && STOPWORDS.has(lower)) {
    return [{ text: word, lead: false, start: baseOffset, end: baseOffset + word.length }];
  }

  const parts = word.split(/(-)/);
  const pieces: FixationPiece[] = [];
  let cursor = baseOffset;

  for (const part of parts) {
    if (!part) continue;
    if (part === '-') {
      pieces.push({ text: '-', lead: false, start: cursor, end: cursor + 1 });
      cursor += 1;
      continue;
    }

    const apostropheIdx = part.search(/['’]/);
    const stem = apostropheIdx > 0 ? part.slice(0, apostropheIdx) : part;
    const suffix = apostropheIdx > 0 ? part.slice(apostropheIdx) : '';

    if (
      (options.skipAcronyms && isAcronym(stem)) ||
      (options.skipStopwords && parts.length === 1 && STOPWORDS.has(stem.toLowerCase()))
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
