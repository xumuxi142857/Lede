export type Panel = 'toc' | 'pdf' | 'notes';

/**
 * Requested widths survive a resize. Only the visible widths are reduced.
 * Reserve 480px of prose plus the canvas and paper padding. Each divider
 * takes another 6px. When a side panel cannot fit, a user action can open
 * it as a temporary overlay instead.
 */
export function readerLayout(
  width: number,
  requested: Record<Panel, number>,
  last: Panel | null,
) {
  const layout = { toc: 0, pdf: 0, notes: 0, overlay: false };
  const { pdf, notes, toc } = requested;
  const preferred = last && requested[last] ? last : pdf ? 'pdf' : notes ? 'notes' : 'toc';
  if (pdf && notes && width >= 568 + 12 + 320 + 280) {
    const budget = width - 568 - 12;
    const preferredBudget = Math.min(budget, Math.max(730, width - 656));
    const ratio = Math.min(1, (preferredBudget - 600) / Math.max(1, pdf + notes - 600));
    layout.pdf = 320 + Math.floor((pdf - 320) * ratio);
    layout.notes = 280 + Math.floor((notes - 280) * ratio);
    if (toc && budget - layout.pdf - layout.notes >= 186) {
      layout.toc = Math.min(toc, budget - layout.pdf - layout.notes - 6);
    }
    if (preferred !== 'toc' || layout.toc) return layout;
    layout.pdf = 0;
    layout.notes = 0;
  }

  const available = width - 628 - 6;
  if (preferred !== 'toc' && available >= (preferred === 'pdf' ? 320 : 280)) {
    layout[preferred] = Math.min(available, requested[preferred]);
    if (toc && available - layout[preferred] >= 186) {
      layout.toc = Math.min(toc, available - layout[preferred] - 6);
    }
  } else if (preferred === 'toc' && toc && width >= 684 + 186) {
    layout.toc = Math.min(toc, width - 684 - 6);
    const side = pdf ? 'pdf' : 'notes';
    const room = available - layout.toc - 6;
    if (room >= (side === 'pdf' ? 320 : 280)) layout[side] = Math.min(requested[side], room);
  } else if (last && requested[last]) {
    layout[last] = Math.min(requested[last], width);
    layout.overlay = true;
  }
  return layout;
}
