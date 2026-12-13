import type { BionicPrefs, ReadingLayout } from '../../api/types';
import { wheelSteps } from './readerZoom';

export const WIDTH_STEP = 4;
export const MAX_WIDTH = 96;

// Measure against the space left after the outline, PDF and notes panes.
// The cap is applied at render time so a temporarily narrow panel never
// changes the width saved for the next full-screen session.
export function minWidthPercent(stage: number, columns: ReadingLayout) {
  const minimum = columns === 'two' && stage >= 860 ? 820 : 560;
  return Math.min(MAX_WIDTH, Math.ceil(100 * minimum / Math.max(1, stage)));
}

export function widthPreference(prefs: BionicPrefs) {
  const value = prefs.pageWidths?.[prefs.columns];
  return typeof value === 'number' && value >= 1 && value <= MAX_WIDTH ? value : undefined;
}

export function setWidthPreference(prefs: BionicPrefs, width?: number): BionicPrefs {
  return { ...prefs, pageWidths: { ...prefs.pageWidths, [prefs.columns]: width } };
}

export function sheetWidth(prefs: BionicPrefs, split: boolean) {
  const percent = widthPreference(prefs);
  if (percent !== undefined) return percent + '%';
  if (prefs.columns === 'single') return 'calc(var(--reader-measure) + ' + (split ? '5rem)' : '8.5rem)');
  // Preserve useful column widths on laptops. Only the adaptive mode caps
  // the line length on panoramic displays. Manual widths can use all 96%.
  return 'clamp(min(88%, 1060px), 76%, max(1780px, 92em))';
}

type WheelSample = Pick<WheelEvent, 'deltaY' | 'deltaX' | 'deltaMode' | 'timeStamp'>;

/** Lock the original target for a gesture, even when the page grows under the pointer.
 * null means a native scroll, zero means the trackpad hasn't travelled a notch yet. */
export function marginGesture() {
  let last = -Infinity;
  let resizing = false;
  const step = wheelSteps();
  return (event: WheelSample, inMargin: boolean) => {
    if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return null;
    if (event.timeStamp - last > 220) resizing = inMargin;
    last = event.timeStamp;
    return resizing ? step(event) : null;
  };
}
