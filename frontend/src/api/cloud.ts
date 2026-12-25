import { useSyncExternalStore } from 'react';
import { flushNoteDrafts } from '../components/notes/useNoteDraft';
import { flushReadingPositions } from '../components/reader/readingPosition';
import type { Choice } from './sync';

export type CloudPaper = {
  digest: string; title: string; ready: boolean; selected: boolean; local: boolean; remote: boolean;
};
type Status = {
  suggestedEnv?: string; suggestedVersion?: 'v3' | 'v4'; authVersion?: 'v3' | 'v4'; managed?: boolean; signed: boolean; env: string; email: string; bound: boolean; busy: boolean; revision: number;
  phase?: { kind: string; index: number; total: number }; error?: string;
  papers: CloudPaper[]; auto?: boolean; future?: boolean; enabled?: boolean; bytes?: number;
  received?: number; sent?: number; waiting?: number; last?: string;
  conflicts: { key: string; title: string; options: Choice[] }[];
  undo?: { id: string; count: number };
};
let status: Status | undefined;
let working = false;
let lastAttempt = 0;
let delayed: number | undefined;
const watchers = new Set<() => void>();
function watch(fn: () => void) {
  watchers.add(fn);
  return () => { watchers.delete(fn); };
}
export const useCloud = () => useSyncExternalStore(watch, () => status);

function update(next: Status) {
  const changed = status && status.revision !== next.revision;
  status = next;
  watchers.forEach(fn => fn());
  if (changed) window.dispatchEvent(new Event('lede-sync-applied'));
}

export async function refreshCloud() {
  const res = await fetch('/api/cloud/status', { cache: 'no-store' });
  if (!res.ok) throw new Error('local');
  const next = await res.json() as Status;
  if (!working || next.busy) update(next);
}

export async function cloudAction(
  action: 'login' | 'signup' | 'verify' | 'logout' | 'options' | 'run' | 'resolve' | 'forget' | 'undo',
  data: object = {},
) {
  if (working) throw new Error('busy');
  working = true;
  lastAttempt = Date.now();
  if (status) update({ ...status, busy: true });
  const progress = window.setInterval(() => { void refreshCloud().catch(() => {}); }, 2000);
  try {
    if (['options', 'run', 'resolve', 'undo', 'forget'].includes(action)) {
      const [saved] = await Promise.all([flushNoteDrafts(), flushReadingPositions()]);
      if (!saved) throw new Error('draft');
    }
    const response = await fetch('/api/cloud/' + action, {
      method: 'POST', body: JSON.stringify(data), headers: { 'Content-Type': 'application/json' },
    });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'local');
    update(result);
  } catch (err) {
    working = false;
    await refreshCloud().catch(() => { if (status) update({ ...status, error: 'local', busy: false }); });
    throw err;
  } finally {
    working = false;
    window.clearInterval(progress);
  }
}

function automatic() {
  if (working || !status?.signed || !status.enabled || !status.auto) return;
  if (status.error === 'expired' || status.error === 'account') return;
  if (document.querySelector('[data-cloud-editing]') || document.activeElement?.matches('input, textarea, [contenteditable="true"]')) return;
  void cloudAction('run', { automatic: true }).catch(() => {});
}

export function paperReadyForCloud() {
  window.clearTimeout(delayed);
  delayed = window.setTimeout(automatic, 4000);
}

export function startCloud() {
  let disposed = false;
  void refreshCloud().then(() => { if (!disposed) automatic(); }).catch(() => {});
  const resume = () => { if (Date.now() - lastAttempt > 60000) automatic(); };
  let dirty = false;
  let changes: number | undefined;
  const edited = () => {
    if (!status?.signed || !status.auto || working) return;
    dirty = true;
    window.clearTimeout(changes);
    changes = window.setTimeout(() => {
      if (!working) automatic();
    }, Math.max(12000, 45000 - (Date.now() - lastAttempt)));
  };
  const leaving = () => {
    if (!dirty || working || Date.now() - lastAttempt < 5000) return;
    dirty = false;
    window.clearTimeout(changes);
    automatic();
  };
  const timer = window.setInterval(() => { if (!document.hidden) automatic(); }, 3 * 60000);
  window.addEventListener('lede-library-edited', edited);
  window.addEventListener('blur', leaving);
  window.addEventListener('focus', resume);
  window.addEventListener('online', automatic);
  return () => {
    disposed = true;
    window.clearInterval(timer);
    window.clearTimeout(changes);
    window.removeEventListener('lede-library-edited', edited);
    window.removeEventListener('blur', leaving);
    window.clearTimeout(delayed);
    window.removeEventListener('focus', resume);
    window.removeEventListener('online', automatic);
  };
}
