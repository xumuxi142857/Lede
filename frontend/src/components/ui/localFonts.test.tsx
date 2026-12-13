import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BIONIC_PREFS, localFontId, resolveReadingFont } from '../../bionic/fixation';
import { ReadingFonts } from './ReadingFonts';
import { commonFonts, listFonts } from './localFonts';

afterEach(() => vi.unstubAllGlobals());

describe('local reading fonts', () => {
  it('preserves legacy preferences and falls back on unknown or unsafe values', () => {
    expect(resolveReadingFont('serif').id).toBe('newsreader');
    expect(resolveReadingFont('sans').id).toBe('inter');
    expect(resolveReadingFont('paper').id).toBe('stix');
    for (const name of ['', '"', 'a,b', 'url(foo)', 'a\\b', 'a;color:red', 'a\nb', '无'.repeat(111)]) {
      expect(localFontId(name)).toBeNull();
      expect(resolveReadingFont('local:' + name).id).toBe('stix');
    }
  });

  it('round-trips one typed Chinese or Latin family with the offline fallback', () => {
    for (const name of ['思源宋体 SC', 'Fira Sans', 'M PLUS 1p', '微软雅黑', 'Georgia']) {
      const local = localFontId('  ' + name + '  ')!;
      const saved = JSON.stringify({ ...DEFAULT_BIONIC_PREFS, fontFamily: local });
      const resolved = resolveReadingFont(JSON.parse(saved).fontFamily);
      expect(resolved.id).toBe(local);
      expect(resolved.name).toBe(name);
      expect(resolved.cssVar).toBe(`"${name}", var(--font-reading-stix)`);
    }
  });

  it('does not request enumeration on mount, deduplicates queried faces and filters unsafe values', async () => {
    const queryLocalFonts = vi.fn().mockResolvedValue([
      { family: 'Georgia' }, { family: 'Georgia' }, { family: 'a;b' }, { family: '思源宋体 SC' },
    ]);
    vi.stubGlobal('window', { queryLocalFonts });
    const html = renderToStaticMarkup(
      <ReadingFonts prefs={{ ...DEFAULT_BIONIC_PREFS, fontFamily: 'local:Georgia' }} onChange={() => {}} />,
    );
    expect(html).toContain('还原字体');
    expect(queryLocalFonts).not.toHaveBeenCalled();
    expect(commonFonts(name => name === 'Georgia')).toEqual(['Georgia']);
    const names = await listFonts();
    expect(names).toHaveLength(2);
    expect(names).toEqual(expect.arrayContaining(['思源宋体 SC', 'Georgia']));
    expect(queryLocalFonts).toHaveBeenCalledTimes(1);
  });
});
