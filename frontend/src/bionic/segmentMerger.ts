import type { HighlightColor, HighlightStyle } from '../api/types';

export interface HighlightRange {
  id: string;
  start: number;
  end: number;
  color: HighlightColor;
  style?: HighlightStyle;
}

export interface VocabRange {
  id: string;
  start: number;
  end: number;
  meaning: string;
  known?: boolean;
}

export interface DecoratedSlice {
  text: string;
  start: number;
  end: number;
  highlightId?: string;
  highlightColor?: HighlightColor;
  highlightStyle?: HighlightStyle;
  vocabId?: string;
  vocabMeaning?: string;
}

/**
 * Partition [baseStart, baseStart + text.length) at highlight and vocabulary mark boundaries.
 * Guarantees lossless text reconstruction regardless of overlap combinations.
 */
export function mergeRangeDecorations(
  text: string,
  baseStart: number,
  highlights: readonly HighlightRange[],
  vocabs: readonly VocabRange[],
): DecoratedSlice[] {
  const baseEnd = baseStart + text.length;
  if (baseEnd <= baseStart) return [];

  const relHl = highlights.filter((h) => h.end > baseStart && h.start < baseEnd);
  const relVoc = vocabs.filter((v) => v.end > baseStart && v.start < baseEnd);
  if (relHl.length === 0 && relVoc.length === 0) {
    return [{ text, start: baseStart, end: baseEnd }];
  }

  const cuts = new Set<number>([baseStart, baseEnd]);
  for (const h of relHl) {
    cuts.add(Math.max(baseStart, h.start));
    cuts.add(Math.min(baseEnd, h.end));
  }
  for (const v of relVoc) {
    cuts.add(Math.max(baseStart, v.start));
    cuts.add(Math.min(baseEnd, v.end));
  }

  const sorted = Array.from(cuts).sort((a, b) => a - b);
  const slices: DecoratedSlice[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const s = sorted[i];
    const e = sorted[i + 1];
    if (e <= s) continue;
    const mid = (s + e) * 0.5;
    // Prefer the most recently created overlapping highlight (last entry in list).
    let activeHl: HighlightRange | undefined;
    for (let k = relHl.length - 1; k >= 0; k--) {
      if (relHl[k].start <= mid && mid < relHl[k].end) {
        activeHl = relHl[k];
        break;
      }
    }
    const activeVoc = relVoc.find((v) => v.start <= mid && mid < v.end);
    slices.push({
      text: text.slice(s - baseStart, e - baseStart),
      start: s,
      end: e,
      highlightId: activeHl?.id,
      highlightColor: activeHl?.color,
      highlightStyle: activeHl?.style,
      vocabId: activeVoc?.id,
      vocabMeaning: activeVoc?.meaning,
    });
  }
  return slices;
}
