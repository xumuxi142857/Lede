import { describe, expect, it } from 'vitest';
import { placeAside } from './ReadingAside';

describe('reading assistant geometry', () => {
  const stage = { left: 218, top: 90, right: 1920, bottom: 980 };
  const sheet = { ...stage, left: 550, right: 1588 };
  const anchor = { left: 900, right: 990, top: 803, bottom: 821 };
  it('stays inside the available margin and above the bottom edge', () => {
    const { mode, style } = placeAside(stage, sheet, anchor, 360, 380);
    expect(mode).toBe('margin');
    expect(style.left).toBeGreaterThan(sheet.right);
    expect(style.left + style.width).toBeLessThan(stage.right);
    expect(style.top + 380).toBeLessThan(stage.bottom);
  });
  it('uses a free side of the stage without covering the selected word or the outline', () => {
    const { mode, style } = placeAside(stage, stage, anchor, 320, 310);
    expect(mode).toBe('overlay');
    expect(style.left).toBeGreaterThan(anchor.right);
  });
  it('limits the popover to the space above the selection in a narrow window', () => {
    const narrow = { ...stage, left: 0, right: 325 };
    const { mode, style } = placeAside(narrow, narrow, { ...anchor, left: 100, right: 190 }, 400, 1400);
    expect(mode).toBe('compact');
    expect(style.top).toBeGreaterThan(stage.top);
    expect(style.top + style.maxHeight).toBeLessThan(anchor.top);
    expect(style.left + style.width).toBeLessThan(narrow.right);
  });
});
