import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdateCheckResult } from '../../api/types';
import { nextLocalDay, noticeMode, releaseText, watchForUpdates } from './updatePolicy';

const update: UpdateCheckResult = {
  ok: true, has_update: true, current_version: '0.5.1', latest_version: '0.6.0',
  cached: false, release_url: '', download_url: '', asset_name: '', published_at: '', notes: '', error: '',
};

describe('release notice', () => {
  it('suppresses outdated, failed or unfinished releases', () => {
    expect(noticeMode(null, null, 0)).toBe('none');
    for (const change of [{ ok: false }, { has_update: false }, { package_pending: true }]) {
      expect(noticeMode({ ...update, ...change }, null, 0)).toBe('none');
    }
  });

  it('shows the banner only for an unseen version, with separate collapse and skip choices', () => {
    const version = update.latest_version;
    expect(noticeMode(update, null, 0)).toBe('banner');
    expect(noticeMode(update, { version, action: 'compact' }, 0)).toBe('compact');
    expect(noticeMode(update, { version, action: 'skip' }, 0)).toBe('none');
    expect(noticeMode(update, { version: '0.5.2', action: 'skip' }, 0)).toBe('banner');
  });

  it('snoozes to the next local calendar day, even at a year boundary', () => {
    const now = new Date(2026, 11, 31, 22, 15).getTime();
    const until = nextLocalDay(now);
    const reminder = { version: update.latest_version, until, action: 'tomorrow' as const };
    expect(until).toEqual(new Date(2027, 0, 1).getTime());
    expect(noticeMode(update, reminder, until - 1)).toBe('none');
    expect(noticeMode(update, reminder, until)).toBe('banner');
    expect(noticeMode({ ...update, latest_version: '0.6.1' }, reminder, now)).toBe('banner');
  });

  it('uses the first actual change in the banner, without the heading or installer boilerplate', () => {
    const { text, summary } = releaseText('## Lede v0.6 (Windows x64)\r\n\r\n### 阅读\r\n- **支持**滚轮。\r\n- [详情](https://example.test)\r\n---\r\n### 安装包');
    expect(text).toBe('阅读\n• 支持滚轮。\n• 详情');
    expect(summary).toBe('支持滚轮。');
    expect(releaseText('').summary).toBe('');
  });
});

describe('background checks', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('waits for a visible window, coalesces focus events, retries offline and stops on opt-out', async () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { hidden: true });
    const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    const check = vi.fn<(signal: AbortSignal) => Promise<void>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const stop = watchForUpdates(check);
    await vi.advanceTimersByTimeAsync(3000);
    expect(check).not.toHaveBeenCalled();
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(20);
    win.dispatchEvent(new Event('focus'));
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(check).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    win.dispatchEvent(new Event('focus'));
    expect(check).toHaveBeenCalledTimes(3);
    stop();
    expect(check.mock.calls[2][0].aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    win.dispatchEvent(new Event('focus'));
    expect(check).toHaveBeenCalledTimes(3);
  });
});
