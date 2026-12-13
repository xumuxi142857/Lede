import { describe, expect, it } from 'vitest';
import { parseInlineNodes } from '../../bionic/inlineParser';
import { readerLayout } from './readerLayout';

describe('reader workspace', () => {
  const defaults = { toc: 228, pdf: 460, notes: 360 };

  it('keeps a readable column on a typical laptop and restores all widths on a wide display', () => {
    const laptop = readerLayout(1366, defaults, 'notes');
    expect(laptop.toc).toBe(0);
    expect(laptop.pdf).toBeGreaterThanOrEqual(320);
    expect(laptop.notes).toBeGreaterThanOrEqual(280);
    expect(1366 - laptop.pdf - laptop.notes - 12 - 76).toBeGreaterThanOrEqual(480);
    expect(readerLayout(1920, defaults, 'notes')).toEqual({ ...defaults, overlay: false });
  });

  it('prefers the last requested panel and uses temporary overlays on narrow windows', () => {
    expect(readerLayout(1100, defaults, 'notes')).toMatchObject({ toc: 0, notes: 360, pdf: 0 });
    expect(readerLayout(1100, defaults, 'pdf')).toMatchObject({ toc: 0, notes: 0, pdf: 460 });
    expect(readerLayout(800, defaults, 'pdf')).toEqual({ toc: 0, notes: 0, pdf: 460, overlay: true });
    expect(readerLayout(800, defaults, null)).toEqual({ toc: 0, notes: 0, pdf: 0, overlay: false });
  });

  it('supports PDF fallback for missing image crops without changing normal parser behavior', () => {
    const text = 'See Table 2 and Figure 1.';
    expect(parseInlineNodes(text, new Set())).toHaveLength(1);
    const parsed = parseInlineNodes(text, new Set(), new Set(), true);
    expect(parsed.filter((n) => n.kind === 'figref').map((n) => n.raw)).toEqual(['Table 2', 'Figure 1']);
  });
});
