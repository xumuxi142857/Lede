import { api } from '../../api/client';

type Position = { last_block_id: string; scroll_ratio: number };
type BlockPlacement = { top: number; height: number };
const unsettled = new Set<() => Promise<void>>();

export async function flushReadingPositions() {
  await Promise.all([...unsettled].map((flush) => flush()));
}

/** Coalesce fast scrolling and keep an unacknowledged position over a reload. */
export function readingPosition(paperId: string, onReading: () => void) {
  const key = 'lede.pendingPosition.' + paperId;
  const placementKey = 'lede.blockPlacement.' + paperId;
  let placement: BlockPlacement | undefined;
  let next: Position | null = null;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const drain = async () => {
    while (next) {
      const position: Position = next;
      next = null;
      try { localStorage.setItem(key, JSON.stringify(position)); } catch { /* storage disabled */ }
      try {
        const saved = await api.updatePaper(paperId, position);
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
      try { localStorage.setItem(placementKey, JSON.stringify({ ...next, ...placement })); } catch { /* optional */ }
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
    change(id: string, ratio: number, block?: BlockPlacement) {
      placement = block;
      next = { last_block_id: id, scroll_ratio: Number(ratio.toFixed(3)) };
      unsettled.add(flush);
      clearTimeout(timer);
      timer = setTimeout(flush, 800);
    },
    flush,
  };
}
