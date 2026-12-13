import type { UpdateCheckResult } from '../../api/types';

export type Reminder = { version: string; action: 'skip' | 'compact' | 'tomorrow'; until?: number };

export function noticeMode(info: UpdateCheckResult | null, reminder: Reminder | null, now: number) {
  if (!info?.ok || !info.has_update || !info.latest_version || info.package_pending) return 'none';
  if (reminder?.version !== info.latest_version) return 'banner';
  if (reminder.action === 'skip' || (reminder.action === 'tomorrow' && Number(reminder.until) > now)) return 'none';
  return reminder.action === 'compact' ? 'compact' : 'banner';
}

export function nextLocalDay(now: number) {
  return new Date(now).setHours(24, 0, 0, 0);
}

// The release workflow appends the same installer instructions to every changelog.
// Show the changelog as plain text. Never insert release HTML into the document.
export function releaseText(notes: string) {
  const lines = notes.split(/^---\s*$/m, 1)[0].split(/\r?\n/);
  const text = lines
    .filter((line) => !/^#{1,6}\s+Lede\b/i.test(line))
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^[-*]\s+/, '• ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*|`/g, '').trim())
    .join('\n').trim();
  const summary = (text.match(/^• (.+)/m)?.[1] ?? text.split('\n')[0]).trim();
  return { text, summary };
}

// The backend owns the two-hour GitHub cache. These inexpensive local checks
// also catch a cache that expired while the desktop window was in the tray.
export function watchForUpdates(check: (signal: AbortSignal) => Promise<void>, lastAttempt = -Infinity) {
  let last = lastAttempt;
  let running = false;
  const controller = new AbortController();
  async function run() {
    const now = Date.now();
    if (document.hidden || running || (now >= last && now - last < 60_000)) return;
    last = now;
    running = true;
    try {
      await check(controller.signal);
    } catch {
      // Offline is expected. Do not erase a known release or interrupt reading.
    } finally {
      running = false;
    }
  }
  const startup = window.setTimeout(run, 2200);
  const periodic = window.setInterval(run, 15 * 60_000);
  const options = { signal: controller.signal };
  document.addEventListener('visibilitychange', run, options);
  window.addEventListener('focus', run, options);
  window.addEventListener('pageshow', (event) => { if (event.persisted) void run(); }, options);
  window.addEventListener('online', run, options);
  return () => {
    controller.abort();
    window.clearTimeout(startup);
    window.clearInterval(periodic);
  };
}
