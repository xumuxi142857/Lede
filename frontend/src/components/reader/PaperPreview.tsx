import { useCallback, useRef } from 'react';
import { ArrowLeft, ExternalLink, Loader2 } from 'lucide-react';
import type { Paper } from '../../api/types';
import { useI18n } from '../../i18n';
import { PdfComparePane } from './PdfComparePane';

interface Props {
  paper: Paper;
  error: string;
  ready: boolean;
  onBack: () => void;
  onRead: (pageIdx: number) => void;
  onRetry: () => void;
}

export function PaperPreview({ paper, error, ready, onBack, onRead, onRetry }: Props) {
  const { t, lang } = useI18n();
  const page = useRef(0);
  const rememberPage = useCallback((idx: number) => { page.current = idx; }, []);
  const failed = paper.parse_status === 'failed';
  const status = {
    queued: t.library.parseQueued,
    downloading_model: t.library.parseDownloading,
    parsing: t.library.parseParsing,
    extracting_meta: t.library.parseMeta,
    ready: t.library.parseDoneToast,
    failed: t.library.parseFailed,
  }[paper.parse_status];
  const message = paper.parse_error_code === 'SCANNED_PDF_UNSUPPORTED'
    ? t.library.scannedError
    : paper.parse_error;

  return (
    <section className="lede-shell flex h-full min-h-0 flex-col">
      <header className="flex min-h-12 shrink-0 items-center gap-3 border-b border-[var(--border)] px-4 py-2 text-[13px]">
        <button type="button" className="inline-flex shrink-0 items-center gap-1" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> {t.reader.back}
        </button>
        <h1 className="min-w-0 flex-1 truncate font-semibold" title={paper.title}>{paper.title}</h1>
        <a
          href={`/api/papers/${encodeURIComponent(paper.id)}/pdf`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[var(--accent)]"
        >
          <ExternalLink className="h-4 w-4" /> {t.reader.openPdf}
        </a>
      </header>
      <div role="status" className="flex shrink-0 items-center justify-center gap-3 bg-[var(--surface-subtle)] px-4 py-2 text-[13px]">
        {failed || error ? (
          <>
            <span className="max-h-20 overflow-auto text-[var(--danger)]">
              {error || [status, message].filter(Boolean).join(' · ')}
            </span>
            <button type="button" onClick={onRetry} className="shrink-0 rounded border border-[var(--border-strong)] px-3 py-1">
              {t.library.retry}
            </button>
          </>
        ) : ready ? (
          <>
            <span>{status}</span>
            <button type="button" onClick={() => onRead(page.current)} className="rounded-md bg-[var(--accent)] px-3 py-1 text-[var(--accent-contrast)]">
              {lang === 'zh' ? '切换到精读' : 'Switch to reader'}
            </button>
          </>
        ) : (
          <>
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            <span>{status} {paper.parse_progress}% · {lang === 'zh' ? '可先阅读原 PDF' : 'Read the original PDF while you wait'}</span>
          </>
        )}
      </div>
      <PdfComparePane
        preview
        paperId={paper.id}
        width={940}
        syncedPageIdx={0}
        syncedBbox={null}
        syncSeq={0}
        onPageChange={rememberPage}
        onClose={onBack}
      />
    </section>
  );
}
