import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, LocateFixed } from 'lucide-react';
import type { TocItem } from '../../api/types';
import { useI18n } from '../../i18n';
import { outlineRows, visibleSection } from './outlineTree';

interface ReaderOutlineProps {
  items: TocItem[];
  width: number;
  isActive: boolean;
  activeId?: string;
  onNavigate: (id: string) => void;
}

export function ReaderOutline({ items, width, isActive, activeId, onNavigate }: ReaderOutlineProps) {
  const { t } = useI18n();
  const rows = useMemo(() => outlineRows(items), [items]);
  const branches = useMemo(() => rows.filter(row => row.hasChildren).map(row => row.block_id), [rows]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const active = rows.find(row => row.block_id === activeId);
  const current = visibleSection(active, collapsed);
  const list = useRef<HTMLElement>(null);
  const centerCurrent = useRef(false);

  useLayoutEffect(() => {
    const nav = list.current;
    const button = nav?.querySelector<HTMLButtonElement>('button[aria-current]');
    if (!isActive || !nav || !button) return;
    // Moving the outline should never scroll the document or steal focus.
    const bounds = nav.getBoundingClientRect();
    const target = button.getBoundingClientRect();
    if (centerCurrent.current || target.top < bounds.top || target.bottom > bounds.bottom) {
      nav.scrollTop += target.top - bounds.top - (bounds.height - target.height) / 2;
    }
    centerCurrent.current = false;
  }, [isActive, current, width, collapsed]);

  if (!width) return null;
  const allFolded = rows.every(row => !row.hasChildren || row.parents.length > 0 || collapsed.has(row.block_id));
  const toggleAll = allFolded ? t.reader.expandContents : t.reader.collapseContents;
  return (
    <aside style={{ width }} className="lede-reader-toc flex h-full shrink-0 flex-col bg-[var(--shell)] py-3">
      <header className="mb-2 flex items-center gap-0.5 px-3">
        <h2 className="mr-auto pl-1 text-[12px] font-semibold tracking-[0.05em] text-[var(--ink-muted)] uppercase">
          {t.reader.toc}
        </h2>
        {active && (
          <button type="button" className="lede-tb-btn" title={t.reader.locateSection}
            aria-label={t.reader.locateSection}
            onClick={() => {
              centerCurrent.current = true;
              setCollapsed(prev => new Set([...prev].filter(id => !active.parents.includes(id))));
            }}
          >
            <LocateFixed className="size-3.5" />
          </button>
        )}
        {branches.length > 0 && (
          <button type="button" className="lede-tb-btn" title={toggleAll} aria-label={toggleAll}
            onClick={() => setCollapsed(new Set(allFolded ? [] : branches))}
          >
            {allFolded ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
          </button>
        )}
      </header>
      <nav ref={list} aria-label={t.reader.toc} className="lede-scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain px-2">
        {!rows.length && <p className="px-2 text-[12px] text-[var(--ink-muted)]">{t.reader.noToc}</p>}
        {rows.map(row => {
          const id = row.block_id;
          if (row.parents.some(parent => collapsed.has(parent))) return null;
          const folded = collapsed.has(id);
          const depth = row.parents.length;
          return (
            <div key={id} className="flex items-start" style={{ paddingInlineStart: Math.min(depth, 3) * 12 }}>
              {row.hasChildren ? (
                <button type="button" aria-expanded={!folded}
                  aria-label={(folded ? t.reader.expandSection : t.reader.collapseSection) + ' ' + row.text}
                  className="grid w-5 shrink-0 place-items-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                  onClick={() => setCollapsed(prev => {
                    const next = new Set(prev);
                    if (folded) next.delete(id);
                    else next.add(id);
                    return next;
                  })}
                >
                  <ChevronRight className={`size-3.5 ${folded ? '' : 'rotate-90'}`} />
                </button>
              ) : branches.length > 0 && <span className="w-5 shrink-0" />}
              <button
                type="button"
                title={row.text}
                aria-current={current === id ? 'location' : undefined}
                onClick={() => onNavigate(id)}
                className={`flex min-w-0 flex-1 items-baseline justify-between gap-2 rounded-lg px-2 py-1.5 text-left leading-snug
                  ${depth ? 'text-[12.5px]' : 'text-[13px] font-semibold'}
                  ${current === id ? 'text-[var(--accent)]' : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'}`}
              >
                <span className="truncate hover:whitespace-normal hover:[overflow-wrap:anywhere]">{row.text}</span>
                <span className="shrink-0 text-[11px] font-normal tabular-nums text-[var(--ink-muted)]">{row.page_idx + 1}</span>
              </button>
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
