import { FileText } from 'lucide-react';
import type { PaperBlock } from '../../api/types';
import { useI18n } from '../../i18n';
import './readerFigure.css';

interface FigureActionsProps {
  block: PaperBlock;
  onSource: (block: PaperBlock) => void;
}

export function FigureActions({ block, onSource }: FigureActionsProps) {
  const { t, lang } = useI18n();
  return (
    <span className="lede-ui-reset lede-figure-actions" lang={lang}>
      <button type="button" onClick={() => onSource(block)}>
        <FileText className="size-3.5" />{t.reader.figureSource} p.{block.page_idx + 1}
      </button>
    </span>
  );
}
