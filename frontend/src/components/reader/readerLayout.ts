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
  if (pdf && notes && width >= 580 + 12 + 380 + 320) {
    const budget = width - 580 - 12;
    const preferredBudget = Math.min(budget, Math.max(760, width - 656));
    const minPair = 380 + 320;
    const reqPair = Math.max(minPair, pdf + notes);
    const ratio = reqPair > minPair ? Math.min(1, Math.max(0, (preferredBudget - minPair) / (reqPair - minPair))) : 0;
    layout.pdf = Math.min(pdf, 380 + Math.floor(Math.max(0, pdf - 380) * ratio));
    layout.notes = Math.min(notes, 320 + Math.floor(Math.max(0, notes - 320) * ratio));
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
