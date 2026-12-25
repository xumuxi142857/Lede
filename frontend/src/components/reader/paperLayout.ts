import type { PaperBlock, PaperTocEntry, TocItem } from '../../api/types';

export type SpreadFlowUnit =
  | { kind: 'block'; block: PaperBlock }
  | { kind: 'callout'; groupId: string; blocks: PaperBlock[] };

/** Group consecutive blocks sharing a vector callout_group into one visual callout card. */
export function groupSpreadFlow(blocks: readonly PaperBlock[]): SpreadFlowUnit[] {
  const units: SpreadFlowUnit[] = [];
  for (const blk of blocks) {
    const cg = blk.callout_group;
    if (cg) {
      const last = units[units.length - 1];
      if (last && last.kind === 'callout' && last.groupId === cg) {
        last.blocks.push(blk);
      } else {
        units.push({ kind: 'callout', groupId: cg, blocks: [blk] });
      }
    } else {
      units.push({ kind: 'block', block: blk });
    }
  }
  return units;
}

function normalizeMatchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[ivxlcdm]+(?:-[a-z]\d*)?\.?\s+/i, '')
    .replace(/^(?:\d+(?:\.\d+)*|[a-z])[.)]?\s+/i, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

/** Match a clicked in-paper TOC row to the closest section heading, falling back to the printed page. */
export function resolvePaperTocTarget(
  entry: PaperTocEntry,
  tocItems: readonly TocItem[],
  pageStartsList: readonly PaperBlock[],
  allBlocks: readonly PaperBlock[],
): { blockId?: string; pageIdx?: number } {
  const targetTitle = normalizeMatchText(entry.title);
  const pageNum = /^\d+$/.test(entry.page.trim()) ? Number(entry.page.trim()) : null;

  if (targetTitle) {
    // 1. Exact normalized title match on the printed page (or anywhere in paper outline).
    const samePageMatch = tocItems.find(
      (item) =>
        (pageNum === null || Math.abs(item.page_idx + 1 - pageNum) <= 1) &&
        normalizeMatchText(item.text) === targetTitle,
    );
    if (samePageMatch) return { blockId: samePageMatch.block_id };

    const anyExact = tocItems.find((item) => normalizeMatchText(item.text) === targetTitle);
    if (anyExact) return { blockId: anyExact.block_id };

    // 2. Prefix / substring match (handles IEEE run-in subheadings like "1) Trigger Detection & Typing:").
    const fuzzyToc = tocItems.find((item) => {
      const norm = normalizeMatchText(item.text);
      return norm.length >= 4 && (norm.includes(targetTitle) || targetTitle.includes(norm));
    });
    if (fuzzyToc) return { blockId: fuzzyToc.block_id };

    // 3. Match run-in numbered paragraphs on the expected page (e.g. "II-A1 Trigger Detection & Typing" -> "1) Trigger Detection & Typing:").
    if (pageNum !== null) {
      const runIn = allBlocks.find(
        (b) =>
          Math.abs(b.page_idx + 1 - pageNum) <= 1 &&
          b.type === 'paragraph' &&
          normalizeMatchText(b.text.slice(0, 96)).startsWith(targetTitle),
      );
      if (runIn) return { blockId: runIn.id };
    }
  }

  // 4. Fallback to the printed page start.
  if (pageNum !== null && pageNum >= 1) {
    const startBlk = pageStartsList.find((b) => b.page_idx === pageNum - 1);
    if (startBlk) return { blockId: startBlk.id };
    return { pageIdx: pageNum - 1 };
  }
  return {};
}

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
    if (notes.size && (b.type === 'abstract' || b.type === 'paragraph' || b.type === 'list_item')) {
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
