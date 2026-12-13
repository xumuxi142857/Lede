import { describe, expect, it } from 'vitest';
import { DEFAULT_BIONIC_PREFS } from '../../bionic/fixation';
import { marginGesture, minWidthPercent, setWidthPreference, sheetWidth, widthPreference } from './readerWidth';

describe('paper width', () => {
  it('remembers the two layouts independently and can return to a measured line length', () => {
    const one = setWidthPreference(DEFAULT_BIONIC_PREFS, 56);
    const two = setWidthPreference({ ...one, columns: 'two' }, 92);
    expect(sheetWidth(two, true)).toBe('92%');
    const single = { ...two, columns: 'single' as const };
    expect(sheetWidth(single, false)).toBe('56%');
    expect(sheetWidth(setWidthPreference(single), false)).toContain('var(--reader-measure)');
    expect(widthPreference(setWidthPreference(two, 999))).toBeUndefined();
    expect(minWidthPercent(2300, 'two')).toBe(36);
    expect(minWidthPercent(450, 'single')).toBe(96);
    expect(minWidthPercent(1130, 'two')).toBe(73);
  });

  it('keeps gestures in their original zone, including trackpad momentum', () => {
    const gesture = marginGesture();
    const wheel = (timeStamp: number, margin: boolean, deltaY = -120, deltaX = 0) =>
      gesture({ timeStamp, deltaY, deltaX, deltaMode: 0 }, margin);
    expect(wheel(0, false)).toBeNull();
    expect(wheel(100, true)).toBeNull();
    expect(wheel(360, true)).toBe(1);
    expect(wheel(410, false)).toBe(1);
    expect(wheel(430, false, -4)).toBe(0);
    expect(wheel(450, false, 3)).toBe(-1);
    expect(wheel(700, false)).toBeNull();
    expect(wheel(930, true, 1, -30)).toBeNull();
  });
});
