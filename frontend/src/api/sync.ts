import { useSyncExternalStore } from 'react';
import { flushNoteDrafts } from '../components/notes/useNoteDraft';
import { flushReadingPositions } from '../components/reader/readingPosition';

export const groups = ['vocab', 'highlights', 'notes', 'progress', 'status'] as const;
export type Group = typeof groups[number];
export type Choice = {
  id: string; name: string; at: string; value: Record<string, string> | null;
};
export type SyncStatus = {
  connected: boolean; auto: boolean; groups: Group[]; busy: boolean; revision: number;
  repo?: string; name?: string; last?: string; error?: string; waiting?: number;
  received?: number; sent?: number; pending?: number;
  conflicts: { key: string; kind: Group; title: string; options: Choice[] }[];
  devices: { name: string; at: string }[];
  undo?: { id: string; count: number; at: string };
};

let current: SyncStatus | undefined;
let running = false;
let lastAttempt = 0;
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function publish(next: SyncStatus) {
  const changed = current && current.revision !== next.revision;
  current = next;
  listeners.forEach(fn => fn());
  if (changed) window.dispatchEvent(new Event('lede-sync-applied'));
}
export function useSyncStatus() {
  return useSyncExternalStore(subscribe, () => current);
}

export async function refreshSync() {
  const res = await fetch('/api/sync/status', { cache: 'no-store' });
  if (!res.ok) throw new Error('local');
  const next = await res.json() as SyncStatus;
  if (!running) publish(next);
  return next;
}

export async function syncAction(
  action: 'connect' | 'options' | 'run' | 'disconnect' | 'resolve' | 'undo',
  body: object = {},
) {
  if (running) throw new Error('busy');
  running = true;
  lastAttempt = Date.now();
  if (current) publish({ ...current, busy: true });
  try {
    if (action !== 'disconnect' && action !== 'options') {
      const [saved] = await Promise.all([flushNoteDrafts(), flushReadingPositions()]);
      if (!saved) throw new Error('draft');
    }
    const res = await fetch('/api/sync/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'invalid');
    publish(data);
  } catch (error) {
    running = false;
    await refreshSync().catch(() => {
      if (current) publish({ ...current, error: 'local', busy: false });
    });
    throw error;
  } finally {
    running = false;
  }
}

export function startSync() {
  let disposed = false;
  const automatic = () => {
    if (disposed || running || !current?.connected || !current.auto) return;
    if (document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return;
    void syncAction('run', { automatic: true }).catch(() => {});
  };
  const resume = () => { if (Date.now() - lastAttempt > 60_000) automatic(); };
  void refreshSync().then(automatic).catch(() => {});
  const timer = window.setInterval(automatic, 5 * 60_000);
  window.addEventListener('online', automatic);
  window.addEventListener('focus', resume);
  return () => {
    disposed = true;
    window.clearInterval(timer);
    window.removeEventListener('online', automatic);
    window.removeEventListener('focus', resume);
  };
}
