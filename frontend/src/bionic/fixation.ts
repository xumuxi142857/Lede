import type { BionicPrefs, BionicPreset, ReadingFontId } from '../api/types';

export interface ReadingFontPreset {
  id: ReadingFontId;
  name: string;
  subZh: string;
  subEn: string;
  cssVar: string;
}

export const READING_FONT_PRESETS: readonly ReadingFontPreset[] = [
  { id: 'stix', name: 'STIX Two', subZh: 'ACL 论文原版', subEn: 'ACL / LaTeX paper', cssVar: 'var(--font-reading-stix)' },
  { id: 'literata', name: 'Literata', subZh: '温润护眼书刊', subEn: 'Soft book serif', cssVar: 'var(--font-reading-literata)' },
  { id: 'newsreader', name: 'Newsreader', subZh: '优雅报刊衬线', subEn: 'Editorial serif', cssVar: 'var(--font-reading-newsreader)' },
  { id: 'source', name: 'Source Serif', subZh: '现代学术衬线', subEn: 'Academic serif', cssVar: 'var(--font-reading-source)' },
  { id: 'palatino', name: 'Palatino', subZh: '古典学位论文', subEn: 'Classic thesis', cssVar: 'var(--font-reading-palatino)' },
  { id: 'inter', name: 'Inter', subZh: '利落无衬线', subEn: 'Crisp UI sans', cssVar: 'var(--font-reading-sans)' },
];

const LEGACY_FONT_MAP: Record<string, ReadingFontId> = {
  serif: 'newsreader',
  paper: 'stix',
  latex: 'stix',
  cambria: 'source',
  sans: 'inter',
  humanist: 'inter',
};

export function resolveReadingFont(id: string | undefined): ReadingFontPreset {
  if (!id) return READING_FONT_PRESETS[0];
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
  fontSize: 17,
  lineHeight: 1.72,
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
