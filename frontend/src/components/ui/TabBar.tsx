import { BookMarked, FileText, Home, X } from 'lucide-react';
import { useI18n } from '../../i18n';

export type WorkspaceTab =
  | {
      id: string;
      kind: 'paper';
      paperId: string;
      title: string;
      blockId: string | null;
      vocabId?: string;
      panel: 'note' | 'highlights' | null;
      openPdf: boolean;
      navSeq: number;
    }
  | {
      id: 'vocab';
      kind: 'vocab';
      paperId: string | null;
      vocabId?: string;
      daily?: boolean;
      navSeq?: number;
    };

interface TabBarProps {
  tabs: WorkspaceTab[];
  activeTabId: string; // 'home' or tab.id
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}

export function TabBar({ tabs, activeTabId, onSelect, onClose }: TabBarProps) {
  const { t } = useI18n();
  if (tabs.length === 0) return null;

  return (
    <div
      role="tablist"
      aria-label="Open tabs"
      className="lede-tabs flex h-9 shrink-0 items-end gap-0.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--shell)] px-2 pt-1 select-none"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeTabId === 'home'}
        onClick={() => onSelect('home')}
        className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-t-lg border-x border-t px-3 text-[12px] font-medium transition-colors ${
          activeTabId === 'home'
            ? 'relative -mb-px border-[var(--border)] bg-[var(--surface)] text-[var(--ink)]'
            : 'border-transparent text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
        }`}
      >
        <Home className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>{t.library.tabHome}</span>
      </button>

      {tabs.map((tab) => {
        const active = activeTabId === tab.id;
        const label = tab.kind === 'vocab' ? t.vocab.title : tab.title || '…';
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onClose(tab.id);
              }
            }}
            onClick={() => onSelect(tab.id)}
            title={label}
            className={`group inline-flex h-8 max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 rounded-t-lg border-x border-t pr-1.5 pl-2.5 text-[12px] transition-colors ${
              active
                ? 'relative -mb-px border-[var(--border)] bg-[var(--surface)] font-medium text-[var(--ink)]'
                : 'border-transparent text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
            }`}
          >
            {tab.kind === 'vocab' ? (
              <BookMarked className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            ) : (
              <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />
            )}
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <button
              type="button"
              aria-label={`Close ${label}`}
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
              className={`rounded p-0.5 transition-opacity hover:bg-[var(--shell-active)] hover:text-[var(--ink)] ${
                active ? 'opacity-70 hover:opacity-100' : 'opacity-0 group-hover:opacity-80'
              }`}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
