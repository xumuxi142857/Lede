import { describe, expect, it } from 'vitest';
import { outlineRows, visibleSection } from './outlineTree';

function headings(...levels: number[]) {
  return levels.map((level, i) => ({ block_id: String(i), level, text: 'Section', page_idx: 0 }));
}

describe('reader outline', () => {
  it('keeps siblings separate and indents by actual parent headings even when levels are skipped', () => {
    const rows = outlineRows(headings(1, 3, 4, 3, 1, 2));
    expect(rows.map(row => row.parents)).toEqual([[], ['0'], ['0', '1'], ['0'], [], ['4']]);
    expect(rows.filter(row => row.hasChildren).map(row => row.block_id)).toEqual(['0', '1', '4']);
  });

  it('highlights the visible ancestor when the current subsection is folded', () => {
    const rows = outlineRows(headings(1, 2, 3, 1));
    expect(visibleSection(rows[2], new Set(['0', '1']))).toBe('0');
    expect(visibleSection(rows[2], new Set(['1']))).toBe('1');
    expect(visibleSection(rows[2], new Set())).toBe('2');
    expect(visibleSection(rows[3], new Set(['0']))).toBe('3');
    expect(visibleSection(undefined, new Set())).toBeUndefined();
  });

  it('leaves flat outlines intact and accepts papers with no table of contents', () => {
    expect(outlineRows(headings(2, 2, 2)).every(row => !row.hasChildren && !row.parents.length)).toBe(true);
    expect(outlineRows([])).toEqual([]);
  });
});
