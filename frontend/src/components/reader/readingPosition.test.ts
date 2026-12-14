import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { Paper } from '../../api/types';
import { flushReadingPositions, readingPosition } from './readingPosition';

const key = 'lede.pendingPosition.paper';
const saved = { reading_status: 'reading' } as Paper;

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('reading position', () => {
  it('measures the last visible line once at rest and keeps paper text out of browser storage', async () => {
    const update = vi.spyOn(api, 'updatePaper').mockResolvedValue(saved);
    const progress = readingPosition('paper', vi.fn());
    const cue = vi.fn(() => ({ offset: 45, lineTop: 134, excerpt: 'Article sentence' }));
    progress.change('b', .3, { top: -8, height: 200 }, cue);
    progress.change('b', .4, { top: -12, height: 200 }, cue);
    expect(cue).not.toHaveBeenCalled();
    await progress.flush();
    expect(cue).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('paper', { last_block_id: 'b', scroll_ratio: .4, last_read_excerpt: 'Article sentence' });
    expect(localStorage.getItem('lede.blockPlacement.paper')).not.toContain('Article sentence');
    expect(progress.line('b', .4)).toEqual({ offset: 45, top: 134 });
    expect(progress.line('b', .2)).toBeUndefined();
  });

  it('restores the point within a reflowed paragraph only for the matching position', async () => {
    const update = vi.spyOn(api, 'updatePaper').mockResolvedValue(saved);
    const progress = readingPosition('paper', vi.fn());
    progress.change('long', .4242, { top: -60, height: 400 });
    await progress.flush();
    expect(update).toHaveBeenCalledWith('paper', { last_block_id: 'long', scroll_ratio: .424 });
    const restored = readingPosition('paper', vi.fn());
    expect(restored.blockTop('long', .424, 400)).toBe(-60);
    expect(restored.blockTop('long', .424, 600)).toBe(-160);
    expect(restored.blockTop('other', .424, 400)).toBeUndefined();
    expect(restored.blockTop('long', .441, 400)).toBeUndefined();
  });

  it('flushes the last block promptly on close and reports a reading-status change', async () => {
    const update = vi.spyOn(api, 'updatePaper').mockResolvedValue(saved);
    const onReading = vi.fn();
    const progress = readingPosition('paper', onReading);
    progress.change('first', 0.1);
    progress.change('last', 0.93214);
    await progress.flush();
    await vi.runAllTimersAsync();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('paper', { last_block_id: 'last', scroll_ratio: 0.932 });
    expect(onReading).toHaveBeenCalledOnce();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('persists failed updates over a reload, then clears the recovery copy', async () => {
    const update = vi.spyOn(api, 'updatePaper').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(saved);
    const progress = readingPosition('paper', vi.fn());
    progress.change('later', 0.44);
    await progress.flush();
    expect(localStorage.getItem(key)).toContain('later');
    const reopened = readingPosition('paper', vi.fn());
    expect(reopened.restore()).toEqual({ last_block_id: 'later', scroll_ratio: 0.44 });
    await flushReadingPositions();
    expect(update).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('waits for outstanding writes, including the latest scroll while a request is running', async () => {
    let complete!: (paper: Paper) => void;
    const firstWrite = new Promise<Paper>((done) => { complete = done; });
    const update = vi.spyOn(api, 'updatePaper').mockReturnValueOnce(firstWrite).mockResolvedValue(saved);
    const progress = readingPosition('paper', vi.fn());
    progress.change('first', 0.1);
    void progress.flush();
    progress.change('next', 0.2);
    const beforeRestore = flushReadingPositions();
    expect(update).toHaveBeenCalledTimes(1);
    complete(saved);
    await beforeRestore;
    expect(update).toHaveBeenLastCalledWith('paper', { last_block_id: 'next', scroll_ratio: 0.2 });
    expect(localStorage.getItem(key)).toBeNull();
  });
});
