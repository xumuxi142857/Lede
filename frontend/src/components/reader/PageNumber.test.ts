import { expect, it } from 'vitest';
import { parsePage } from './PageNumber';

it('accepts one-based page numbers including the first and last, and full-width digits', () => {
  expect(parsePage('1', 28)).toBe(1);
  expect(parsePage(' ２８ ', 28)).toBe(28);
  expect(parsePage('007', 28)).toBe(7);
});

it('rejects out-of-range, blank and non-integer page input', () => {
  for (const text of ['0', '29', '', '  ', '2.4', '2e1', '12px', '-1', '+4']) {
    expect(parsePage(text, 28)).toBeNull();
  }
});
