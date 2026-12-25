import { useState } from 'react';
import { ChevronDown, ChevronUp, List } from 'lucide-react';
import type { PaperBlock, PaperTocEntry } from '../../api/types';

interface PaperTocCardProps {
  block: PaperBlock;
  lang: 'zh' | 'en';
  flashed?: boolean;
  blockRef?: (el: HTMLElement | null) => void;
  onSelectEntry: (entry: PaperTocEntry) => void;
}

export function PaperTocCard({ block, lang, flashed, blockRef, onSelectEntry }: PaperTocCardProps) {
  const entries = block.toc_entries ?? [];
  const [collapsed, setCollapsed] = useState(false);
  const title = (block.toc_title || (lang === 'zh' ? '目录' : 'Contents')).trim();
  const isTwoCol = entries.length >= 14;
  const canToggle = entries.length > 20;

  return (
    <nav
      ref={blockRef}
      aria-label={title}
      className={`lede-paper-toc lede-spread-span-all lede-ui-reset scroll-mt-20 ${flashed ? 'lede-flash' : ''}`}
      data-multi-col={isTwoCol ? 'true' : undefined}
    >
      <div className="lede-paper-toc-head">
        <span className="lede-paper-toc-title">
          <List className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
          <span>{title}</span>
          <span className="lede-paper-toc-count">{entries.length}</span>
        </span>
        {canToggle && (
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
            className="lede-paper-toc-toggle"
          >
            <span>{collapsed ? (lang === 'zh' ? '展开目录' : 'Expand') : (lang === 'zh' ? '收起' : 'Collapse')}</span>
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
        )}
      </div>

      {!collapsed && (
        <ol className="lede-paper-toc-list">
          {entries.map((entry, idx) => {
            const level = Math.max(0, Math.min(2, entry.level ?? 0));
            return (
              <li key={`${entry.label}-${entry.title}-${idx}`} className="lede-paper-toc-item" data-level={level}>
                <button
                  type="button"
                  onClick={() => onSelectEntry(entry)}
                  className="lede-paper-toc-btn"
                >
                  {entry.label && <span className="lede-paper-toc-num">{entry.label}</span>}
                  <span className="lede-paper-toc-label">{entry.title}</span>
                  {entry.page && (
                    <>
                      <span className="lede-paper-toc-leader" aria-hidden="true" />
                      <span className="lede-paper-toc-page">{entry.page}</span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </nav>
  );
}
