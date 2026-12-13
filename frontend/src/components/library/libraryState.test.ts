import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { Paper, ParseJob } from '../../api/types';
import { applyJobs, isPending, searchTarget, splitUpload } from './libraryState';

const job: ParseJob = {
  id: 'p1', title: 'Test', parse_status: 'parsing', parse_progress: 10,
  parse_error_code: '', parse_error: '', metadata_pending: false,
};

describe('library activity', () => {
  it('merges only changed rows and keeps local reading state', () => {
    const papers = [{ ...job, starred: true }, { ...job, id: 'p2' }] as Paper[];
    expect(applyJobs(papers, new Map([[job.id, job]]))).toBe(papers);
    const updated = applyJobs(papers, new Map([[job.id, { ...job, parse_progress: 25 }]]));
    expect(updated[0]).toMatchObject({ parse_progress: 25, starred: true });
    expect(updated[1]).toBe(papers[1]);
  });

  it('tracks online enrichment after the reader is available', () => {
    expect(isPending(job)).toBe(true);
    expect(isPending({ ...job, parse_status: 'ready', metadata_pending: true })).toBe(true);
    expect(isPending({ ...job, parse_status: 'ready' })).toBe(false);
    expect(isPending({ ...job, parse_status: 'failed' })).toBe(false);
  });

  it('routes annotation matches to their block and notes to the note panel', () => {
    expect(searchTarget({ match_field: 'highlight', block_id: 'p1:b2' })).toEqual({
      panel: 'highlights', blockId: 'p1:b2',
    });
    expect(searchTarget({ match_field: 'note' }).panel).toBe('note');
    expect(searchTarget({ match_field: 'body' }).panel).toBeUndefined();
  });
});

describe('batch import', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the correct failed and duplicate files even with identical names', () => {
    const files = ['A', 'B', 'C'].map((value) => new File([value], 'source.pdf'));
    const accepted = { ...job } as Paper;
    const batch = splitUpload(files, {
      items: [accepted],
      errors: [{ filename: 'source.pdf', index: 1, code: 'INVALID_PDF', message: 'Invalid PDF' }],
      duplicates: [{ filename: 'source.pdf', index: 2, existing_paper: accepted, reason: 'sha256' }],
    });
    expect(batch.accepted).toBe(1);
    expect(batch.failed).toHaveLength(1);
    expect(batch.failed[0]).toBe(files[1]);
    expect(batch.messages).toEqual(['source.pdf · Invalid PDF']);
    expect(batch.duplicates[0].retryFile).toBe(files[2]);
  });

  it('sends two independent one-time metadata choices and defaults to local only', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', fetch);
    const file = new File(['test'], 'example.pdf');
    await api.uploadPdfs([file], null, false, { online_metadata: true, llm_metadata: false });
    await api.uploadPdfs([file]);
    await api.refreshMetadata('paper', { online_metadata: false, llm_metadata: true });
    const forms = fetch.mock.calls.slice(0, 2).map(([, init]) => init.body as FormData);
    expect(forms[0].get('online_metadata')).toBe('true');
    expect(forms[0].get('llm_metadata')).toBe('false');
    expect(forms[1].get('online_metadata')).toBe('false');
    expect(forms[1].get('llm_metadata')).toBe('false');
    expect(fetch.mock.calls[2][0]).toBe('/api/papers/paper/refresh-metadata?online_metadata=false&llm_metadata=true');
  });
});
