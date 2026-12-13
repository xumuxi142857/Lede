import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { FileText, FoldHorizontal, UnfoldHorizontal } from 'lucide-react';
import type { PaperBlock } from '../../api/types';
import { useI18n } from '../../i18n';
import { zoomAnchor } from './readerZoom';
import './readerFigure.css';

export function useWideFigure(
  stage: RefObject<HTMLElement | null>,
  blocks: RefObject<Map<string, HTMLElement>>,
  isActive: boolean,
  anchorSelector: string,
) {
  const [wideFigureId, setWideFigureId] = useState('');
  const restore = useRef<(() => void) | undefined>(undefined);

  const toggleWideFigure = useCallback((id: string) => {
    const area = stage.current;
    const figure = blocks.current.get(id);
    if (area && figure) {
      const before = figure.getBoundingClientRect();
      const viewport = area.getBoundingClientRect();
      if (before.bottom > viewport.top && before.top < viewport.bottom) {
        // Keep the same part of the figure in view when the column layout reflows.
        const y = (Math.max(before.top, viewport.top) + Math.min(before.bottom, viewport.bottom)) / 2;
        const ratio = (y - before.top) / Math.max(1, before.height);
        restore.current = () => {
          const after = figure.getBoundingClientRect();
          area.scrollTop += after.top + after.height * ratio - y;
        };
      } else {
        restore.current = zoomAnchor(area, anchorSelector);
      }
    }
    setWideFigureId(current => current === id ? '' : id);
  }, [stage, blocks, anchorSelector]);

  const collapseWideFigure = useCallback(() => {
    if (!wideFigureId) return false;
    toggleWideFigure(wideFigureId);
    return true;
  }, [wideFigureId, toggleWideFigure]);

  useLayoutEffect(() => {
    const area = stage.current;
    if (!isActive || !area) return;
    const figure = blocks.current.get(wideFigureId);
    const size = () => {
      if (!figure) return;
      const width = Math.max(figure.clientWidth, area.clientWidth - 32);
      figure.style.setProperty('--figure-width', width + 'px');
    };
    size();
    restore.current?.();
    restore.current = undefined;
    if (!figure) return;
    const observer = new ResizeObserver(size);
    observer.observe(area);
    return () => {
      observer.disconnect();
      figure.style.removeProperty('--figure-width');
    };
  }, [isActive, wideFigureId, stage, blocks]);

  return { wideFigureId, toggleWideFigure, collapseWideFigure };
}

interface FigureActionsProps {
  block: PaperBlock;
  onSource: (block: PaperBlock) => void;
  expanded?: boolean;
  onToggle?: (id: string) => void;
}

export function FigureActions({ block, expanded, onToggle, onSource }: FigureActionsProps) {
  const { t, lang } = useI18n();
  return (
    <span className="lede-ui-reset lede-figure-actions" lang={lang}>
      {onToggle && (
        <button type="button" aria-expanded={expanded} onClick={() => onToggle(block.id)}
          title={expanded ? t.reader.restoreFigure + ' (Esc)' : t.reader.widenFigure}>
          {expanded ? <FoldHorizontal className="size-3.5" /> : <UnfoldHorizontal className="size-3.5" />}
          {expanded ? t.reader.restoreFigure : t.reader.widenFigure}
        </button>
      )}
      <button type="button" onClick={() => onSource(block)}>
        <FileText className="size-3.5" />{t.reader.figureSource} p.{block.page_idx + 1}
      </button>
    </span>
  );
}
