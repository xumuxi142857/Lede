import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { CornerDownLeft } from 'lucide-react';
import { clampFloatingPosition } from '../../utils/selectionAnchor';
import { useI18n } from '../../i18n';
import { findSentenceAtOffset } from '../../bionic/tokenizer';

type Box = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>;

/** Prefer paper margins, then the opposite side of the reading area, never resizing the page. */
export function placeAside(stage: Box, sheet: Box, anchor: Box, preferred: number, height: number) {
  const min = stage.left + 12, max = stage.right - 12;
  const above = stage.top + 10, below = stage.bottom - 10;
  const width = Math.max(1, Math.min(preferred, max - min));
  const preferredTop = Math.max(above, anchor.top - 28);
  const top = Math.max(above, Math.min(preferredTop, below - height));
  const maxHeight = Math.max(1, below - above);
  const gap = 14;
  for (const [side, room, edge] of [
    ['right', max - sheet.right - gap, sheet.right + gap],
    ['left', sheet.left - gap - min, sheet.left - gap],
  ] as const) {
    if (room >= 264) {
      const w = Math.min(room, preferred);
      return { mode: 'margin', style: { left: side === 'right' ? edge : edge - w, top, width: w, maxHeight } };
    }
  }
  const freeRight = max - anchor.right - gap, freeLeft = anchor.left - min - gap;
  if (Math.max(freeRight, freeLeft) >= width) {
    const left = freeRight >= freeLeft ? max - width : min;
    return { mode: 'overlay', style: { left, top, width, maxHeight } };
  }
  const left = Math.max(min, Math.min(max - width, (anchor.left + anchor.right - width) / 2));
  const up = anchor.top - gap - above, down = below - anchor.bottom - gap;
  const h = Math.min(maxHeight, Math.max(80, up, down));
  const y = down >= up ? anchor.bottom + gap : anchor.top - gap - Math.min(h, height);
  return { mode: 'compact', style: { left, top: Math.max(above, Math.min(y, below - Math.min(h, height))), width, maxHeight: h } };
}

export function recallSentence(el: HTMLElement, text: string, offset: number, stage: HTMLElement) {
  const pieces = Array.from(el.querySelectorAll<HTMLElement>('[data-os][data-oe]'));
  const raised = new Set(pieces.filter(p => p.tagName === 'SUP').map(p => Number(p.dataset.os)));
  const { start, end } = findSentenceAtOffset(text, offset, raised);
  const target = pieces.find(p => Number(p.dataset.os) <= offset && Number(p.dataset.oe) > offset);
  const rect = (target ?? pieces[0])?.getBoundingClientRect();
  const area = stage.getBoundingClientRect();
  if (rect && (rect.top < area.top || rect.bottom > area.bottom)) {
    stage.scrollTop += rect.top - area.top - stage.clientHeight * .38;
  }
  const marked = pieces.filter(p => Number(p.dataset.os) < end && Number(p.dataset.oe) > start);
  const stamp = String(performance.now());
  marked.forEach(p => { p.dataset.recalled = stamp; });
  window.setTimeout(() => marked.forEach(p => {
    if (p.dataset.recalled === stamp) delete p.dataset.recalled;
  }), 2050);
  stage.focus({ preventScroll: true });
}

interface AsideProps {
  anchor: DOMRect;
  width: number;
  onLeave?: () => void;
  kind: 'word' | 'translation' | 'figure' | 'citation' | 'footnote';
  onReturn: () => void;
  children: ReactNode;
}

export function ReadingAside({ anchor, width, kind, onReturn, children, onLeave }: AsideProps) {
  const { t } = useI18n();
  const ref = useRef<HTMLElement>(null);
  const preview = Boolean(onLeave);
  useLayoutEffect(() => {
    if (preview) return;
    const panel = ref.current;
    const stage = panel?.closest('.lede-reader-shell')?.querySelector<HTMLElement>('.lede-reader-stage');
    const sheet = stage?.querySelector<HTMLElement>('.lede-paper-sheet');
    if (!panel || !stage || !sheet) return;
    const place = () => {
      if (!stage.clientWidth) return;
      const bounds = stage.getBoundingClientRect();
      const { mode, style } = placeAside(
        { left: bounds.left, right: bounds.left + stage.clientWidth, top: bounds.top, bottom: bounds.bottom },
        sheet.getBoundingClientRect(), anchor, width, panel.offsetHeight,
      );
      panel.dataset.placement = mode;
      for (const [key, value] of Object.entries(style)) panel.style.setProperty(
        key === 'maxHeight' ? 'max-height' : key, value + 'px',
      );
    };
    place();
    const observer = new ResizeObserver(place);
    for (const el of [stage, sheet, panel]) observer.observe(el);
    return () => observer.disconnect();
  }, [anchor, width, preview]);
  if (onLeave) return (
    <div data-floating-overlay="true" data-figure-preview={kind === 'figure' ? '' : undefined}
      onMouseLeave={onLeave} className="lede-reading-aside lede-scroll" data-placement="preview"
      style={{ ...clampFloatingPosition(anchor, width, kind === 'figure' ? 290 : 148, true), width }}>
      {children}
    </div>
  );
  return (
    <aside ref={ref} data-floating-overlay="true" data-kind={kind}
      className="lede-reading-aside lede-scroll" aria-live="polite">
      {children}
      <button type="button" className="lede-return-sentence" onClick={onReturn}>
        <CornerDownLeft size={14} />{t.vocab.returnToText}<kbd>Esc</kbd>
      </button>
    </aside>
  );
}
