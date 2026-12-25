import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { NoteDraft } from './noteDraft';

// Keep a pending writer alive across a fast close/reopen of the same tab.
const attached = new Map<string, { writer: NoteDraft }>();
export type NoteDraftState = ReturnType<typeof useNoteDraft>;

export async function flushNoteDrafts(): Promise<boolean> {
  const results = await Promise.all([...attached.values()].map(({ writer }) => writer.flush()));
  return results.every(Boolean);
}

function storage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function useNoteDraft(
  resource: string,
  initial: string | undefined,
  write: (value: string) => Promise<unknown>,
) {
  const key = 'lede.note-draft.v1.' + resource;
  // Load once per resource. Background list refreshes and replies to older
  // PATCH requests must not replace the text currently in the editor.
  const ready = initial !== undefined;
  const writer = useMemo(
    () => attached.get(key)?.writer ?? new NoteDraft(key, initial ?? '', write, ready ? storage() : undefined),
    [key, ready],
  );
  const snapshot = useSyncExternalStore(writer.subscribe, writer.snapshot);

  useLayoutEffect(() => {
    if (!ready) return;
    const attachment = { writer };
    attached.set(key, attachment);
    const flush = () => { void writer.flush(); };
    const onVisibility = () => { if (document.hidden) flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      // Remove only the attachment owned by this mount, even if React
      // immediately remounts the same writer in development StrictMode.
      void writer.flush().finally(() => {
        if (attached.get(key) === attachment) attached.delete(key);
      });
    };
  }, [key, ready, writer]);

  return { ...snapshot, acceptRemote: writer.acceptRemote, change: writer.change, retry: writer.retry, useSaved: writer.useSaved, flush: writer.flush };
}
