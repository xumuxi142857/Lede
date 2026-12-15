import { memo, useMemo, type MouseEvent } from 'react';
import { isMathIdentifier, splitWordFixation, type FixationOptions } from '../../bionic/fixation';
import { parseInlineNodes } from '../../bionic/inlineParser';
import { mergeRangeDecorations, type HighlightRange, type VocabRange } from '../../bionic/segmentMerger';
import { findSentenceAtOffset, tokenizeTextRun } from '../../bionic/tokenizer';

export interface ClickedWordInfo {
  blockId: string;
  word: string;
  startOffset: number;
  endOffset: number;
  sentence: string;
  vocabId?: string;
  rect: DOMRect;
}

export interface ClickedHighlightInfo {
  highlightId: string;
  rect: DOMRect;
}

export interface ClickedSentenceInfo {
  blockId: string;
  startOffset: number;
  endOffset: number;
  text: string;
  rect: DOMRect;
}

export interface ClickedCitationInfo {
  keys: string[];
  sourceBlockId: string;
  startOffset: number;
  rect: DOMRect;
}

export interface ClickedFigureInfo {
  figKey: string;
  label: string;
  sourceBlockId: string;
  startOffset: number;
  rect: DOMRect;
}

export interface FindMatchSpan {
  start: number;
  end: number;
  active: boolean;
}

export type FootnoteInfo = { blockId: string; startOffset: number; rect: DOMRect; text: string };

interface BionicTextProps {
  paperId: string;
  blockId: string;
  text: string;
  isSample?: boolean;
  bionicEnabled: boolean;
  raisedOffsets?: ReadonlySet<number>;
  footnotes?: ReadonlyMap<string, string>;
  onFootnote?: (info: FootnoteInfo) => void;
  fixation: FixationOptions;
  knownRefs: ReadonlySet<string>;
  knownFigures?: ReadonlySet<string>;
  highlights: readonly HighlightRange[];
  vocabs: readonly VocabRange[];
  findMatches?: readonly FindMatchSpan[];
  activeWordRange?: { start: number; end: number } | null;
  onWordClick: (info: ClickedWordInfo) => void;
  onHighlightClick?: (info: ClickedHighlightInfo) => void;
  onSentenceShiftClick: (info: ClickedSentenceInfo) => void;
  onCitationInteract: (info: ClickedCitationInfo, trigger: 'hover' | 'click') => void;
  onFigureInteract?: (info: ClickedFigureInfo, trigger: 'hover' | 'click') => void;
  wasDragged: () => boolean;
}

function findHitClass(start: number, end: number, matches?: readonly FindMatchSpan[]): string {
  if (!matches || matches.length === 0) return '';
  let hit = false;
  for (const m of matches) {
    if (m.end > start && m.start < end) {
      if (m.active) return 'lede-find-active';
      hit = true;
    }
  }
  return hit ? 'lede-find-hit' : '';
}

const SAMPLE_WORDS: Record<string, readonly string[]> = {
  'p1-b2': ['prosody', 'redundant'],
  'p1-b3': ['disentanglement', 'degraded', 'calibration', 'dropout'],
  'p1-b5': ['modality-invariant', 'mitigate'],
  'p2-b3': ['modality-invariant'],
  'p2-b4': ['mitigate'],
};

export const BionicText = memo(function BionicText({
  paperId,
  blockId,
  text,
  isSample,
  bionicEnabled,
  raisedOffsets,
  footnotes,
  onFootnote,
  fixation,
  knownRefs,
  knownFigures,
  highlights,
  vocabs,
  findMatches,
  activeWordRange,
  onWordClick,
  onHighlightClick,
  onSentenceShiftClick,
  onCitationInteract,
  onFigureInteract,
  wasDragged,
}: BionicTextProps) {
  const inlineNodes = useMemo(
    () => parseInlineNodes(text, knownRefs, knownFigures, Boolean(onFigureInteract)).map((node) =>
      node.kind === 'text' ? { ...node, tokens: tokenizeTextRun(node.value, node.start) } : node,
    ),
    [text, knownRefs, knownFigures, onFigureInteract],
  );

  const handleWordMouseClick = (
    e: MouseEvent<HTMLSpanElement>,
    word: string,
    start: number,
    end: number,
    saved?: VocabRange,
    highlightId?: string,
  ) => {
    if (wasDragged()) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length >= 1) return;
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const sentenceSpan = findSentenceAtOffset(text, start, raisedOffsets);
    if (e.shiftKey) {
      onSentenceShiftClick({
        blockId,
        startOffset: sentenceSpan.start,
        endOffset: sentenceSpan.end,
        text: sentenceSpan.cleanText,
        rect,
      });
      return;
    }
    if (highlightId && !saved && onHighlightClick) {
      onHighlightClick({ highlightId, rect });
      return;
    }
    // Use the entire saved range, even when only one word of a phrase was clicked.
    onWordClick({
      blockId,
      word: saved ? text.slice(saved.start, saved.end) : word,
      startOffset: saved?.start ?? start,
      endOffset: saved?.end ?? end,
      sentence: sentenceSpan.cleanText,
      vocabId: saved?.id,
      rect,
    });
  };

  return (
    <span data-block-text="true" data-block-id={blockId}>
      {inlineNodes.map((node) => {
        if (node.kind === 'inline_img') {
          return (
            <img
              key={node.start}
              src={`/api/papers/${encodeURIComponent(paperId)}/assets/${encodeURIComponent(node.filename)}`}
              width={node.width}
              height={node.height}
              alt="formula"
              loading="lazy"
              decoding="async"
              className="asset-inline-math"
              data-os={node.start}
              data-oe={node.end}
            />
          );
        }

        if (node.kind === 'citation') {
          return (
            <span
              key={node.start}
              role="button"
              tabIndex={0}
              data-os={node.start}
              data-oe={node.end}
              className={`lede-cite ${findHitClass(node.start, node.end, findMatches)}`}
              onMouseEnter={(e) =>
                onCitationInteract(
                  { keys: node.keys, sourceBlockId: blockId, startOffset: node.start, rect: e.currentTarget.getBoundingClientRect() },
                  'hover',
                )
              }
              onClick={(e) => {
                e.stopPropagation();
                onCitationInteract(
                  { keys: node.keys, sourceBlockId: blockId, startOffset: node.start, rect: e.currentTarget.getBoundingClientRect() },
                  'click',
                );
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onCitationInteract(
                    { keys: node.keys, sourceBlockId: blockId, startOffset: node.start, rect: e.currentTarget.getBoundingClientRect() },
                    'click',
                  );
                }
              }}
            >
              {node.raw}
            </span>
          );
        }

        if (node.kind === 'figref') {
          return (
            <span
              key={node.start}
              role="button"
              tabIndex={0}
              data-os={node.start}
              data-oe={node.end}
              className={`lede-cite ${findHitClass(node.start, node.end, findMatches)}`}
              onMouseEnter={(e) =>
                onFigureInteract?.(
                  {
                    figKey: node.figKey,
                    label: node.raw,
                    sourceBlockId: blockId, startOffset: node.start,
                    rect: e.currentTarget.getBoundingClientRect(),
                  },
                  'hover',
                )
              }
              onClick={(e) => {
                e.stopPropagation();
                onFigureInteract?.(
                  {
                    figKey: node.figKey,
                    label: node.raw,
                    sourceBlockId: blockId, startOffset: node.start,
                    rect: e.currentTarget.getBoundingClientRect(),
                  },
                  'click',
                );
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onFigureInteract?.(
                    {
                      figKey: node.figKey,
                      label: node.raw,
                      sourceBlockId: blockId, startOffset: node.start,
                      rect: e.currentTarget.getBoundingClientRect(),
                    },
                    'click',
                  );
                }
              }}
            >
              {node.raw}
            </span>
          );
        }

        return node.tokens.map((tok) => {
          if (tok.kind === 'word') {
            const isActive =
              activeWordRange != null &&
              activeWordRange.start < tok.end &&
              activeWordRange.end > tok.start;
            const tokVocab = vocabs.find((v) => v.end > tok.start && v.start < tok.end);
            const tokHighlight = highlights.findLast((h) => h.end > tok.start && h.start < tok.end);
            const pieces = bionicEnabled && !tokVocab && !isMathIdentifier(text, tok)
              ? splitWordFixation(tok.text, tok.start, fixation)
              : [{ text: tok.text, lead: false, start: tok.start, end: tok.end }];

            return (
              <span
                key={tok.start}
                className="lede-word"
                data-sample-word={isSample && SAMPLE_WORDS[blockId]?.includes(tok.text) ? 'true' : undefined}
                data-active-word={isActive ? 'true' : undefined}
                data-acronym={/^[A-Z]{2,}s?$/.test(tok.text) || undefined}
                data-known={tokVocab?.known || undefined}
                title={tokVocab?.meaning}
                onClick={(e) => handleWordMouseClick(e, tok.text, tok.start, tok.end, tokVocab, tokHighlight?.id)}
              >
                {pieces.map((piece) => {
                  const slices = mergeRangeDecorations(piece.text, piece.start, highlights, vocabs);
                  return slices.map((sl) => {
                    const cls = [
                      piece.lead ? 'b-lead' : 'b-tail',
                      sl.highlightColor ? `lede-hl-${sl.highlightColor}` : '',
                      sl.vocabId ? 'lede-vocab-mark' : '',
                      findHitClass(sl.start, sl.end, findMatches),
                    ]
                      .filter(Boolean)
                      .join(' ');
                    return (
                      <span
                        key={sl.start}
                        className={cls}
                        data-os={sl.start}
                        data-oe={sl.end}
                        data-hl-id={sl.highlightId}
                        data-mark-style={sl.highlightStyle}
                        data-vocab-id={sl.vocabId}
                      >
                        {sl.text}
                      </span>
                    );
                  });
                })}
              </span>
            );
          }

          const Tag = tok.kind === 'number' && raisedOffsets?.has(tok.start) ? 'sup' : 'span';
          const note = Tag === 'sup' && onFootnote && footnotes?.get(tok.text);
          const openNote = note ? (el: HTMLElement) => onFootnote?.({
            blockId, text: note, startOffset: Math.max(0, tok.start - 1), rect: el.getBoundingClientRect(),
          }) : undefined;
          const slices = mergeRangeDecorations(tok.text, tok.start, highlights, vocabs);
          return slices.map((sl) => {
            const cls = [
              bionicEnabled && tok.kind !== 'space' ? 'b-tail' : '',
              sl.highlightColor ? `lede-hl-${sl.highlightColor}` : '',
              sl.vocabId ? 'lede-vocab-mark' : '',
              findHitClass(sl.start, sl.end, findMatches),
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <Tag
                key={sl.start}
                role={openNote ? 'button' : undefined}
                tabIndex={openNote ? 0 : undefined}
                onClick={openNote && (e => { if (!wasDragged()) openNote(e.currentTarget); })}
                onKeyDown={openNote && (e => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openNote(e.currentTarget); }
                })}
                className={cls || undefined}
                data-os={sl.start}
                data-oe={sl.end}
                data-hl-id={sl.highlightId}
                data-mark-style={sl.highlightStyle}
              >
                {sl.text}
              </Tag>
            );
          });
        });
      })}
    </span>
  );
});
