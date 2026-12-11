import { findSentenceAtOffset } from '../bionic/tokenizer';

export interface SelectionAnchor {
  blockId: string;
  startOffset: number;
  endOffset: number;
  quote: string;
  sentence: string;
  rect: DOMRect;
}

function resolveOffsetInBlock(blockEl: HTMLElement, container: Node, offset: number): number | null {
  let el: HTMLElement | null =
    container.nodeType === Node.ELEMENT_NODE ? (container as HTMLElement) : container.parentElement;

  while (el && el !== blockEl) {
    const rawStart = el.dataset.os;
    if (rawStart !== undefined) {
      const base = Number(rawStart);
      if (Number.isNaN(base)) return null;
      if (container.nodeType === Node.TEXT_NODE) {
        // Sum sibling text lengths preceding this text node inside the offset span.
        let prior = 0;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let cur: Node | null;
        while ((cur = walker.nextNode())) {
          if (cur === container) return base + prior + offset;
          prior += cur.textContent?.length ?? 0;
        }
        return base + offset;
      }
      const rawEnd = Number(el.dataset.oe ?? rawStart);
      return offset === 0 ? base : rawEnd;
    }
    el = el.parentElement;
  }

  // Fallback: compute relative to all descendant offset nodes before the boundary position.
  const probe = document.createRange();
  try {
    probe.setStart(blockEl, 0);
    probe.setEnd(container, offset);
    const len = probe.toString().length;
    return len;
  } catch {
    return null;
  }
}

export function captureSelectionAnchor(
  getBlockText: (blockId: string) => string | undefined,
): { anchor: SelectionAnchor | null; crossBlock: boolean } {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    return { anchor: null, crossBlock: false };
  }
  const range = sel.getRangeAt(0);
  const startEl =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const endEl =
    range.endContainer.nodeType === Node.ELEMENT_NODE
      ? (range.endContainer as HTMLElement)
      : range.endContainer.parentElement;

  const startBlock = startEl?.closest<HTMLElement>('[data-block-text="true"]');
  const endBlock = endEl?.closest<HTMLElement>('[data-block-text="true"]');
  if (!startBlock || !endBlock) return { anchor: null, crossBlock: false };
  if (startBlock !== endBlock) return { anchor: null, crossBlock: true };

  const blockId = startBlock.dataset.blockId;
  if (!blockId) return { anchor: null, crossBlock: false };
  const fullText = getBlockText(blockId);
  if (!fullText) return { anchor: null, crossBlock: false };

  const s = resolveOffsetInBlock(startBlock, range.startContainer, range.startOffset);
  const e = resolveOffsetInBlock(startBlock, range.endContainer, range.endOffset);
  if (s === null || e === null) return { anchor: null, crossBlock: false };

  let startOffset = Math.max(0, Math.min(s, e));
  let endOffset = Math.min(fullText.length, Math.max(s, e));
  while (startOffset < endOffset && /\s/.test(fullText[startOffset])) startOffset++;
  while (endOffset > startOffset && /\s/.test(fullText[endOffset - 1])) endOffset--;

  const quote = fullText.slice(startOffset, endOffset).trim();
  if (quote.length < 2) return { anchor: null, crossBlock: false };

  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return { anchor: null, crossBlock: false };

  const sentence = findSentenceAtOffset(fullText, Math.floor((startOffset + endOffset) / 2)).cleanText;
  return {
    anchor: { blockId, startOffset, endOffset, quote, sentence, rect },
    crossBlock: false,
  };
}

export function clampFloatingPosition(
  anchorRect: { left: number; top: number; right: number; bottom: number; width: number },
  boxWidth: number,
  boxHeight: number,
  preferAbove = false,
): { left: number; top: number } {
  const margin = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const centerX = anchorRect.left + anchorRect.width / 2;
  const left = Math.max(margin, Math.min(vw - boxWidth - margin, centerX - boxWidth / 2));

  const belowTop = anchorRect.bottom + 8;
  const aboveTop = anchorRect.top - boxHeight - 8;
  let top = preferAbove ? aboveTop : belowTop;
  if (preferAbove && aboveTop < margin && belowTop + boxHeight <= vh - margin) {
    top = belowTop;
  } else if (!preferAbove && belowTop + boxHeight > vh - margin && aboveTop >= margin) {
    top = aboveTop;
  }
  top = Math.max(margin, Math.min(vh - boxHeight - margin, top));
  return { left, top };
}
