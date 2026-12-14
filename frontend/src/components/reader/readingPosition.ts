import { api } from '../../api/client';

type Position = { last_block_id: string; scroll_ratio: number };
type BlockPlacement = { top: number; height: number };
type ReadingCue = { excerpt?: string; offset?: number; lineTop?: number };
const unsettled = new Set<() => Promise<void>>();

/** Hit-test one visible line after scrolling stops. Probe around the gap
 * between baselines without measuring every word of a long paragraph. */
export function visibleLine(block: HTMLElement, probe: number) {
  const distance = (r: DOMRect) => Math.max(0, r.top - probe, probe - r.bottom);
  const rect = Array.from(block.getClientRects()).sort((a, b) => distance(a) - distance(b))[0];
  if (!rect || distance(rect) > 80) return;
  const row = Math.min(rect.bottom - 6, Math.max(rect.top + 6, probe));
  for (const dy of [0, 9, -9, 16, -16]) {
    const line = document.elementsFromPoint(rect.left + Math.min(68, rect.width / 3), row + dy)
      .find((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute('data-os') && block.contains(el));
    if (line) return line;
  }
}

export async function flushReadingPositions() {
  await Promise.all([...unsettled].map((flush) => flush()));
}

/** Coalesce fast scrolling and keep an unacknowledged position over a reload. */
export function readingPosition(paperId: string, onReading: () => void) {
  const key = 'lede.pendingPosition.' + paperId;
  const placementKey = 'lede.blockPlacement.' + paperId;
  let placement: BlockPlacement | undefined;
  let readCue: (() => ReadingCue) | undefined;
  let excerpt: string | undefined;
  let next: Position | null = null;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const drain = async () => {
    while (next) {
      const position: Position = next;
      const preview = excerpt;
      excerpt = undefined;
      next = null;
      try { localStorage.setItem(key, JSON.stringify(position)); } catch { /* storage disabled */ }
      try {
        const saved = await api.updatePaper(paperId, preview ? { ...position, last_read_excerpt: preview } : position);
        if (saved.reading_status === 'reading') onReading();
      } catch {
        if (next) continue;
        break;
      }
      try {
        if (!next && localStorage.getItem(key) === JSON.stringify(position)) localStorage.removeItem(key);
      } catch { /* storage disabled */ }
    }
  };

  const flush = (): Promise<void> => {
    clearTimeout(timer);
    // This window's paragraph geometry stays local. Keep the server's block
    // and ratio as the portable fallback when changing machines or layouts.
    if (next && placement) {
      // Measure a single line once scrolling settles. Only offsets go into
      // browser storage. The short text preview stays in the local library.
      const cue = readCue?.();
      readCue = undefined;
      excerpt = cue?.excerpt;
      try { localStorage.setItem(placementKey, JSON.stringify({
        ...next, ...placement, offset: cue?.offset, lineTop: cue?.lineTop,
      })); } catch { /* optional */ }
      placement = undefined;
    }
    if (next && pending) {
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* storage disabled */ }
    }
    if (pending) return pending;
    if (!next) return Promise.resolve();
    unsettled.add(flush);
    pending = drain().finally(() => {
      pending = undefined;
      if (!next) unsettled.delete(flush);
    });
    return pending;
  };

  return {
    restore(): Position | null {
      try {
        const value = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (typeof value?.last_block_id === 'string' && typeof value.scroll_ratio === 'number') {
          const position = { last_block_id: value.last_block_id, scroll_ratio: Math.min(1, Math.max(0, value.scroll_ratio)) };
          next = position;
          void flush();
          return position;
        }
      } catch { /* no valid position */ }
      return null;
    },
    blockTop(id: string, ratio: number, height: number) {
      try {
        const saved = JSON.parse(localStorage.getItem(placementKey) ?? 'null');
        if (saved?.last_block_id !== id || saved.scroll_ratio !== ratio ||
            !Number.isFinite(saved.top) || !Number.isFinite(saved.height) || saved.height <= 0) return;
        // Preserve the point inside a long paragraph under the 140px reading
        // probe. A block below the probe (e.g. after the abstract) keeps its gap.
        return saved.top >= 140 ? saved.top : 140 + (saved.top - 140) * height / saved.height;
      } catch { return; }
    },
    line(id: string, ratio: number) {
      try {
        const saved = JSON.parse(localStorage.getItem(placementKey) ?? 'null');
        if (saved?.last_block_id === id && saved.scroll_ratio === ratio &&
          Number.isSafeInteger(saved.offset) && saved.offset >= 0 && Number.isFinite(saved.lineTop)) {
          return { offset: Number(saved.offset), top: Number(saved.lineTop) };
        }
      } catch { /* missing placement */ }
    },
    change(id: string, ratio: number, block?: BlockPlacement, cue?: () => ReadingCue) {
      readCue = cue;
      excerpt = undefined;
      placement = block;
      next = { last_block_id: id, scroll_ratio: Number(ratio.toFixed(3)) };
      unsettled.add(flush);
      clearTimeout(timer);
      timer = setTimeout(flush, 800);
    },
    flush,
  };
}
