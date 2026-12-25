import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteDraft } from './noteDraft';

function memory() {
  const records = new Map<string, string>();
  return {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value); },
    removeItem: (key: string) => { records.delete(key); },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(() => { vi.useRealTimers(); });

describe('paper and collection autosave', () => {
  it('accepts a received note without writing it back or replacing pending edits', async () => {
    const write = vi.fn(async (_value: string) => {});
    const draft = new NoteDraft('paper', 'initial', write, memory());
    draft.acceptRemote('other computer');
    expect(draft.snapshot().value).toBe('other computer');
    expect(write).not.toHaveBeenCalled();
    draft.change('typing');
    draft.acceptRemote('later import');
    expect(draft.snapshot().value).toBe('typing');
    expect(await draft.flush()).toBe(true);
    expect(write.mock.calls).toEqual([['typing']]);
  });

  it('flushes immediately on close or export, without a second debounced request', async () => {
    vi.useFakeTimers();
    const storage = memory();
    const write = vi.fn(async (_value: string) => {});
    const draft = new NoteDraft('paper', '', write, storage);
    draft.change('first');
    draft.change('first and last');
    expect(draft.snapshot().status).toBe('saving');
    expect(storage.getItem('paper')).toContain('first and last');
    expect(await draft.flush()).toBe(true);
    await vi.runAllTimersAsync();
    expect(write.mock.calls).toEqual([['first and last']]);
    expect(storage.getItem('paper')).toBeNull();
    expect(draft.snapshot().status).toBe('saved');
  });

  it('serializes in-flight revisions, preserving the latest change after an old reply', async () => {
    const storage = memory();
    const first = deferred();
    const final = deferred();
    const write = vi.fn((value: string) => value === 'one' ? first.promise : final.promise);
    const draft = new NoteDraft('collection', 'base', write, storage);
    draft.change('one');
    const saving = draft.flush();
    draft.change('two');
    draft.change('three');
    expect(draft.flush()).toBe(saving);
    expect(write).toHaveBeenCalledTimes(1);
    first.resolve();
    await first.promise;
    expect(write.mock.calls).toEqual([['one'], ['three']]);
    expect(draft.snapshot()).toMatchObject({ status: 'saving', value: 'three' });
    expect(JSON.parse(storage.getItem('collection')!)).toEqual({ base: 'one', value: 'three' });
    final.resolve();
    expect(await saving).toBe(true);
    expect(storage.getItem('collection')).toBeNull();
  });

  it('keeps failed edits and deliberate deletions until the user retries', async () => {
    const storage = memory();
    const fail = vi.fn().mockRejectedValue(new Error('offline'));
    const draft = new NoteDraft('paper', 'old', fail, storage);
    draft.change('');
    expect(await draft.flush()).toBe(false);
    expect(draft.snapshot()).toMatchObject({ status: 'failed', backedUp: true });
    const retry = vi.fn().mockResolvedValue(undefined);
    const reopened = new NoteDraft('paper', 'old', retry, storage);
    expect(reopened.snapshot()).toMatchObject({ status: 'recovered', value: '' });
    expect(await reopened.flush()).toBe(false);
    expect(retry).not.toHaveBeenCalled();
    expect(await reopened.retry()).toBe(true);
    expect(retry).toHaveBeenCalledWith('');
    expect(reopened.snapshot().status).toBe('saved');
  });

  it('does not overwrite newer saved text with a recovered draft', async () => {
    const storage = memory();
    storage.setItem('paper', JSON.stringify({ base: 'old', value: 'unsaved' }));
    const write = vi.fn();
    const draft = new NoteDraft('paper', 'other edit', write, storage);
    expect(draft.snapshot().status).toBe('conflict');
    draft.change('edited draft');
    expect(await draft.flush()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    draft.useSaved();
    expect(draft.snapshot()).toMatchObject({ status: 'saved', value: 'other edit' });
    expect(storage.getItem('paper')).toBeNull();
  });

  it('supports explicit retry when local storage is unavailable', async () => {
    const write = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const draft = new NoteDraft('paper', '', write);
    draft.change('keep me');
    expect(await draft.flush()).toBe(false);
    expect(draft.snapshot()).toMatchObject({ status: 'failed', backedUp: false });
    expect(await draft.retry()).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
  });
});
