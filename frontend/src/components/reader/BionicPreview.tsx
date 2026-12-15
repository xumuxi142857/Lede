import type { CSSProperties } from 'react';
import type { BionicPrefs, PaperBlock } from '../../api/types';
import { emphasisStyle, isMathIdentifier, splitWordFixation } from '../../bionic/fixation';
import { parseInlineNodes } from '../../bionic/inlineParser';
import type { VocabRange } from '../../bionic/segmentMerger';
import { tokenizeTextRun } from '../../bionic/tokenizer';

export interface PreviewSource {
  blocks: readonly PaperBlock[];
  activeBlockId: string;
  authorBlocks: ReadonlySet<string>;
  captionIds: ReadonlySet<string>;
  vocabByBlock: ReadonlyMap<string, readonly VocabRange[]>;
}

export function previewParagraph({ blocks, activeBlockId, authorBlocks, captionIds }: PreviewSource) {
  const current = Math.max(0, blocks.findIndex(b => b.id === activeBlockId));
  for (let distance = 0; distance < blocks.length; distance++) {
    for (const index of distance ? [current + distance, current - distance] : [current]) {
      const b = blocks[index];
      if (!b || b.section !== 'body' || (b.type !== 'paragraph' && b.type !== 'abstract') ||
          authorBlocks.has(b.id) || captionIds.has(b.id)) continue;
      const prose = b.text.slice(0, 512).replace(/\[\[INLINE_IMG:[^\]]*\]\]/g, ' ');
      if (/[a-z]{3,}.*[a-z]{3,}/is.test(prose)) return b;
    }
  }
}

const emptyRefs = new Set<string>();

export function BionicPreview({ source, prefs, zh }: { source: PreviewSource; prefs: BionicPrefs; zh: boolean }) {
  const block = previewParagraph(source);
  const text = block?.text.slice(0, 512) ??
    'The researchers compared results across different datasets to see how well the model handled new examples.';
  const saved = block && source.vocabByBlock.get(block.id);
  const style = {
    ...emphasisStyle(prefs),
    '--reader-size': prefs.fontSize + 'px',
    '--reader-leading': prefs.lineHeight,
  } as CSSProperties;
  return (
    <div className="lede-word-preview">
      <header>
        <span>{block ? (zh ? '当前论文' : 'Current paper') : (zh ? '示例' : 'Sample')}</span>
        {block && <span>{zh ? '第 ' + (block.page_idx + 1) + ' 页' : 'Page ' + (block.page_idx + 1)}</span>}
      </header>
      <div lang="en" className="lede-prose" style={style}
        data-bionic={prefs.preset === 'off' ? 'off' : 'on'} data-peeking="false">
        {parseInlineNodes(text, emptyRefs, undefined, true).map(node => {
          if (node.kind === 'inline_img') return ' … ';
          if (node.kind !== 'text') return node.raw;
          return tokenizeTextRun(node.value, node.start).map(tok => {
            if (tok.kind !== 'word' || isMathIdentifier(text, tok) ||
              saved?.some(v => v.end > tok.start && v.start < tok.end)) return tok.text;
            return splitWordFixation(tok.text, tok.start, prefs).map(piece =>
              <span key={piece.start} className={piece.lead ? 'b-lead' : 'b-tail'}>{piece.text}</span>);
          });
        })}
      </div>
    </div>
  );
}
