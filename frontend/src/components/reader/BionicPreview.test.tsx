import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { PaperBlock } from '../../api/types';
import { DEFAULT_BIONIC_PREFS } from '../../bionic/fixation';
import { BionicPreview, previewParagraph, type PreviewSource } from './BionicPreview';

const source: PreviewSource = {
  blocks: ['Author Name', 'Figure Caption', 'Reading papers [[INLINE_IMG:math.png|2|3]]', 'Different paragraph']
    .map((text, i) => ({ id: String(i), text, type: 'paragraph', section: 'body', page_idx: i } as PaperBlock)),
  activeBlockId: '0', authorBlocks: new Set(['0']), captionIds: new Set(['1']), vocabByBlock: new Map(),
};

it('tracks the active paragraph while excluding authors, captions and inline asset paths', () => {
  expect(previewParagraph(source)?.id).toBe('2');
  expect(previewParagraph({ ...source, activeBlockId: '3' })?.id).toBe('3');
  const html = renderToStaticMarkup(<BionicPreview source={source} prefs={DEFAULT_BIONIC_PREFS} zh />);
  expect(html).toContain('第 3 页');
  expect(html).toContain('b-lead');
  expect(html).not.toContain('math.png');
  expect(html).not.toContain('data-block-id');
});

it('labels the fallback explicitly when the paper has no English text', () => {
  const html = renderToStaticMarkup(<BionicPreview source={{ ...source, blocks: [] }}
    prefs={{ ...DEFAULT_BIONIC_PREFS, preset: 'off' }} zh={false} />);
  expect(html).toContain('Sample');
  expect(html).not.toContain('b-lead');
});
