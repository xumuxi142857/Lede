import { BookMarked, ChevronRight, Columns2, FileText, Highlighter, NotebookPen } from 'lucide-react';
import type { Paper } from '../../api/types';
import { useI18n } from '../../i18n';
import type { OpenPaperOptions } from '../../pages/LibraryPage';

interface PaperResourcesProps {
  paper: Paper;
  expanded: boolean;
  onRead: () => void;
  onOpenPaper: (paperId: string, opts: OpenPaperOptions) => void;
  onOpenVocab: (paperId: string) => void;
}

function notePreview(paper: Paper) {
  return (
    paper.note_excerpt ||
    (paper.note_md || '')
      .split('\n')
      .map((ln) =>
        ln.replace(/^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/, '').replace(/[*_`~]+/g, '').trim(),
      )
      .find((ln) => ln && ln !== '---') ||
    ''
  );
}

export function PaperResources({ paper, expanded, onRead, onOpenPaper, onOpenVocab }: PaperResourcesProps) {
  const { lang, t: { library: l } } = useI18n();
  const ready = paper.parse_status === 'ready';
  const missing = paper.parse_error_code === 'PDF_MISSING';
  const hasNote = paper.has_note ?? Boolean(paper.note_md?.trim());
  const highlights = paper.highlight_count ?? 0;
  const words = paper.vocab_count ?? 0;
  const hasCounts = highlights > 0 || words > 0;
  if (!expanded && !hasNote && !hasCounts) return null;

  const preview = expanded && hasNote ? notePreview(paper) : '';
  const pageCount = paper.page_count + (lang === 'zh' ? ' 页' : paper.page_count === 1 ? ' page' : ' pages');
  const openPanel = (panel: 'note' | 'highlights') => onOpenPaper(paper.id, { title: paper.title, panel });
  const iconSize = expanded ? 16 : 13;
  return (
    <div className={expanded ? 'paper-links paper-links-open' : 'paper-links paper-links-compact'}
      role="group" aria-label={paper.title} onClick={event => event.stopPropagation()}>
      {expanded && (
        <div className="paper-file">
          <button type="button" className="paper-action paper-read" onClick={onRead} disabled={missing}>
            <span className="paper-symbol"><FileText size={16} aria-hidden="true" /></span>
            <span className="paper-label">{ready ? l.childPdf : (lang === 'zh' ? '原 PDF' : 'Original PDF')}</span>
            {paper.pdf_filename && <span className="paper-preview" title={paper.pdf_filename}>{paper.pdf_filename}</span>}
            {paper.page_count > 0 && <span className="paper-pages">{pageCount}</span>}
          </button>
          {ready && !missing && (
            <button className="paper-compare" type="button"
              onClick={() => onOpenPaper(paper.id, { openPdf: true, title: paper.title })}>
              <Columns2 size={14} aria-hidden="true" />{l.childOriginalPdf}
            </button>
          )}
        </div>
      )}
      {hasNote && (
        <button type="button" className="paper-action paper-note" disabled={!ready} onClick={() => openPanel('note')}>
          <span className="paper-symbol"><NotebookPen size={iconSize} aria-hidden="true" /></span>
          <span className="paper-label">{l.childNote}</span>
          {preview && <span className="paper-preview" title={preview}>{preview}</span>}
          {expanded && <ChevronRight className="paper-go" size={14} aria-hidden="true" />}
        </button>
      )}
      {hasCounts && (
        <div className="paper-counts">
          {highlights > 0 && (
            <button type="button" className="paper-action paper-marks" disabled={!ready} onClick={() => openPanel('highlights')}>
              <Highlighter size={iconSize} aria-hidden="true" />{l.childHighlights}
              <span className="paper-number">{highlights}</span>
            </button>
          )}
          {words > 0 && (
            <button type="button" className="paper-action paper-words" onClick={() => onOpenVocab(paper.id)}>
              <BookMarked size={iconSize} aria-hidden="true" />{l.childVocab}
              <span className="paper-number">{words}</span>
            </button>
          )}
        </div>
      )}
      {expanded && !hasCounts && !hasNote && <p className="paper-no-links">{l.childEmptyHint}</p>}
    </div>
  );
}
