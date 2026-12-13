import { describe, expect, it } from 'vitest';
import { readerSize, wheelSteps } from './readerZoom';

describe('reader zoom', () => {
  it('does not shrink on horizontal wheels and accepts line / pixel notches', () => {
    const step = wheelSteps();
    expect(step({ deltaY: 0, deltaMode: 0, timeStamp: 0 })).toBe(0);
    expect(step({ deltaY: -120, deltaMode: 0, timeStamp: 1 })).toBe(1);
    expect(step({ deltaY: -3, deltaMode: 1, timeStamp: 20 })).toBe(1);
    expect(step({ deltaY: 100, deltaMode: 0, timeStamp: 24 })).toBe(-1);
  });
  it('groups trackpad events and responds immediately when reversing direction', () => {
    const step = wheelSteps();
    expect([-3, -6, -40, -15, 4, 3].map((deltaY, i) =>
      step({ deltaY, deltaMode: 0, timeStamp: 12 * i }),
    )).toEqual([1, 0, 0, 1, -1, 0]);
    expect(step({ deltaY: 3, deltaMode: 0, timeStamp: 500 })).toBe(-1);
  });
  it('uses the same bounds on the wheel, keyboard, and toolbar', () => {
    expect([7, 13, 18, 26, 40].map(readerSize)).toEqual([13, 13, 18, 26, 26]);
  });
});
