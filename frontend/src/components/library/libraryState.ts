import type { DuplicateUpload, Paper, ParseJob, SearchHit, UploadPdfResponse } from '../../api/types';

export type RetryDuplicate = DuplicateUpload & { retryFile?: File; retryArxiv?: string };
export type DroppedBatch = { files: File[]; collectionId: string | null; result?: UploadPdfResponse };

export function splitUpload(files: File[], result: UploadPdfResponse, zh = false) {
  return {
    accepted: result.items.length,
    failed: result.errors.map((err) => files[err.index]).filter(Boolean),
    messages: result.errors.map((err) => {
      const message = zh && err.code === 'INVALID_PDF' ? '文件为空或 PDF 格式无效'
        : zh && err.code === 'FILE_TOO_LARGE' ? '超过单个文件大小限制' : err.message;
      return `${err.filename} · ${message}`;
    }),
    duplicates: result.duplicates.map((dup): RetryDuplicate => ({
      ...dup,
      retryFile: dup.index === undefined ? files.find((f) => f.name === dup.filename) : files[dup.index],
    })),
  };
}

export function isPending(paper: ParseJob) {
  return paper.metadata_pending || (paper.parse_status !== 'ready' && paper.parse_status !== 'failed');
}

export function applyJobs(papers: Paper[], jobs: Map<string, ParseJob>) {
  let changed = false;
  const next = papers.map((paper) => {
    const job = jobs.get(paper.id);
    if (!job || (paper.parse_status === job.parse_status && paper.parse_progress === job.parse_progress &&
        paper.title === job.title && paper.metadata_pending === job.metadata_pending &&
        paper.parse_error_code === job.parse_error_code && paper.parse_error === job.parse_error)) return paper;
    changed = true;
    return { ...paper, ...job };
  });
  return changed ? next : papers;
}

export function searchTarget(hit: Pick<SearchHit, 'match_field' | 'block_id'>) {
  const panel = hit.match_field === 'highlight' ? 'highlights' : hit.match_field === 'note' ? 'note' : undefined;
  return { panel, blockId: hit.block_id || null } as const;
}
