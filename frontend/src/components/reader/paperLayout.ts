import type { PaperBlock } from '../../api/types';

const bylineClue = /@|https?:\/\/|www\.|\b(?:university|institute|department|school|college|laboratory|labs?|faculty|research center)\b|大学|研究所|学院/i;
const names = /(?:\p{Lu}[\p{L}.'’-]*\s+){1,3}\p{Lu}[\p{L}.'’-]*[\d,†‡*¹²³\s]*(?:,|\band\b|$)/u;

// Cached papers don't have a dedicated block type for the author list.
// Stop at the first real section, even when the model missed the title.
export function bylineIds(blocks: readonly PaperBlock[]) {
  const ids = new Set<string>();
  let title = false;
  for (const b of blocks) {
    if (b.page_idx !== 0) break;
    if (b.type === 'title') { title = true; continue; }
    if (b.type !== 'paragraph' || b.bbox[1] > 460) break;
    const text = b.text.trim();
    if (/^(?:(?:abstract|introduction|summary|keywords?)\b|摘要|引言|关键词)/iu.test(text)) break;
    const clue = bylineClue.test(text) || names.test(text);
    if (!clue && (!title || text.length > 100 || /[.!?。]$/.test(text))) break;
    if (text.length > 900 || (text.length > 130 && /[.!?。]\s+[A-Z][a-z]+\s+[a-z]/.test(text))) break;
    ids.add(b.id);
  }
  return ids;
}

/** Only fold an identifiable affiliation suffix, never an ambiguous author line. */
export function affiliationStart(text: string) {
  const match = /(?<=\d)\s+\d{1,2}\s*(?=\p{Lu})/u.exec(text);
  if (!match || !bylineClue.test(text.slice(match.index))) return;
  return match.index;
}

// Link a raised marker only to a unique note on the same source page.
export function pageFootnotes(blocks: readonly PaperBlock[]) {
  const notes = new Map<string, string>();
  for (const b of blocks) {
    if (b.type !== 'footnote') continue;
    const key = b.text.match(/^\s*(\d{1,3})(?!\d)/)?.[1];
    if (key) notes.set(key, notes.has(key) ? '' : b.text);
  }
  return notes;
}

// Old parses flattened superscripts. Only recover sentence-final numbers
// corroborated by a footnote on the same page, never arbitrary ".1" strings.
export function pageSuperscripts(blocks: readonly PaperBlock[], bylines?: ReadonlySet<string>) {
  const notes = new Set<string>();
  const result = new Map<string, Set<number>>();
  for (const b of blocks) {
    if (b.type !== 'footnote') continue;
    const n = b.text.match(/^\s*(\d{1,3})(?!\d)/)?.[1];
    if (n) notes.add(n);
  }
  for (const b of blocks) {
    const offsets = new Set(b.raised_offsets);
    if (bylines?.has(b.id)) {
      // Some versions joined the author line and first affiliation as
      // "…Name1,2 1 University …". Retain every character and its offset.
      for (const m of b.text.matchAll(/\p{L} ?(\d{1,2}(?:,\d{1,2})*)(?=, | \d|$)|(?<=\d )(\d{1,2})(?= ?\p{Lu})/gu)) {
        offsets.add(m.index + (m[1] ? m[0].length - m[1].length : 0));
      }
    }
    if (notes.size && (b.type === 'abstract' || b.type === 'paragraph')) {
      for (const m of b.text.matchAll(/(\p{L}{2,})[.!?。](\d{1,3})(?=\s|$)/gu)) {
        if (notes.has(m[2]) && !/^(?:fig|tab|eq|sec|vol|no|ref|ver|pp)$/i.test(m[1])) {
          offsets.add(m.index + m[0].length - m[2].length);
        }
      }
    }
    if (offsets.size) result.set(b.id, offsets);
  }
  return result;
}

export function pageStarts(body: readonly PaperBlock[], references: readonly PaperBlock[]) {
  const starts = new Map<number, PaperBlock>();
  for (const blocks of [body, references]) {
    for (const b of blocks) {
      if (!starts.has(b.page_idx)) starts.set(b.page_idx, b);
    }
  }
  return [...starts.values()].sort((a, b) => a.page_idx - b.page_idx);
}
