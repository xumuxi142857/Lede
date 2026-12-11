import { useState, type ReactNode } from 'react';
import {
  ArrowUpCircle,
  BookMarked,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Folder,
  FolderPlus,
  Hash,
  Library,
  Pencil,
  Plus,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { Collection, LibraryCounts, ReadingStatus, TagItem, ThemeId, UpdateCheckResult } from '../../api/types';
import { useI18n } from '../../i18n';

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'starred' }
  | { kind: 'status'; status: ReadingStatus }
  | { kind: 'collection'; id: string }
  | { kind: 'tag'; name: string };

interface LibrarySidebarProps {
  width: number;
  filter: LibraryFilter;
  onFilterChange: (next: LibraryFilter) => void;
  counts: LibraryCounts;
  collections: Collection[];
  tags: TagItem[];
  onRefresh: () => void;
  onOpenVocab: () => void;
  onOpenSettings: () => void;
  vocabCount: number;
  updateInfo?: UpdateCheckResult | null;
  onDismissUpdate?: (version: string) => void;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
}

export function LibrarySidebar({
  width,
  filter,
  onFilterChange,
  counts,
  collections,
  tags,
  onRefresh,
  onOpenVocab,
  onOpenSettings,
  vocabCount,
  updateInfo = null,
  onDismissUpdate,
  theme,
  onThemeChange,
}: LibrarySidebarProps) {
  const { t, lang, setLang } = useI18n();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creatingParent, setCreatingParent] = useState<string | null | undefined>(undefined);
  const [draftName, setDraftName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const byParent = new Map<string | null, Collection[]>();
  for (const c of collections) {
    const key = c.parent_id ?? null;
    const list = byParent.get(key) ?? [];
    list.push(c);
    byParent.set(key, list);
  }

  const toggleExpand = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const commitCreate = async () => {
    const name = draftName.trim();
    const parentId = creatingParent ?? null;
    setCreatingParent(undefined);
    setDraftName('');
    if (!name) return;
    await api.createCollection(name, parentId);
    if (parentId) {
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.delete(parentId);
        return next;
      });
    }
    onRefresh();
  };

  const commitRename = async () => {
    const id = renamingId;
    const name = renameText.trim();
    setRenamingId(null);
    setRenameText('');
    if (!id || !name) return;
    await api.updateCollection(id, { name });
    onRefresh();
  };

  const handleDelete = async (c: Collection) => {
    if (!window.confirm(t.library.deleteCollectionConfirm)) return;
    await api.deleteCollection(c.id);
    if (filter.kind === 'collection' && filter.id === c.id) {
      onFilterChange({ kind: 'all' });
    }
    onRefresh();
  };

  const navItem = (active: boolean, icon: ReactNode, label: string, count: number, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${
        active
          ? 'bg-[var(--shell-active)] font-medium text-[var(--ink)]'
          : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
      }`}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span className={active ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}>{icon}</span>
        <span className="truncate">{label}</span>
      </span>
      {count > 0 && <span className="ml-2 text-[11.5px] tabular-nums text-[var(--ink-faint)]">{count}</span>}
    </button>
  );

  const renderTree = (parentId: string | null, depth: number): ReactNode => {
    const nodes = byParent.get(parentId) ?? [];
    return (
      <>
        {nodes.map((c) => {
          const children = byParent.get(c.id) ?? [];
          const hasChildren = children.length > 0;
          const isOpen = !collapsed.has(c.id);
          const isActive = filter.kind === 'collection' && filter.id === c.id;
          return (
            <div key={c.id}>
              {renamingId === c.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitRename();
                  }}
                  style={{ paddingLeft: `${8 + depth * 14}px` }}
                  className="py-0.5 pr-1"
                >
                  <input
                    autoFocus
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => e.key === 'Escape' && setRenamingId(null)}
                    className="w-full rounded-md border border-[var(--accent)] bg-[var(--elevated)] px-2 py-1 text-[12.5px]"
                  />
                </form>
              ) : (
                <div
                  style={{ paddingLeft: `${6 + depth * 14}px` }}
                  className={`group flex items-center rounded-lg pr-1.5 text-[13px] transition-colors ${
                    isActive
                      ? 'bg-[var(--shell-active)] font-medium text-[var(--ink)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => hasChildren && toggleExpand(c.id)}
                    aria-label="Toggle sub-collections"
                    className={`flex h-6 w-4 shrink-0 items-center justify-center text-[var(--ink-faint)] ${
                      hasChildren ? 'hover:text-[var(--ink)]' : 'invisible'
                    }`}
                  >
                    {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onFilterChange({ kind: 'collection', id: c.id })}
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
                  >
                    <Folder className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'}`} />
                    <span className="truncate">{c.name}</span>
                  </button>
                  <span className="ml-1 text-[11.5px] tabular-nums text-[var(--ink-faint)] group-hover:hidden">
                    {c.paper_count > 0 ? c.paper_count : ''}
                  </span>
                  <div className="hidden items-center gap-0.5 group-hover:flex">
                    <button
                      type="button"
                      title={t.nav.newSubCollection}
                      onClick={() => {
                        setCreatingParent(c.id);
                        setDraftName('');
                      }}
                      className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--elevated)] hover:text-[var(--ink)]"
                    >
                      <FolderPlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title={t.nav.rename}
                      onClick={() => {
                        setRenamingId(c.id);
                        setRenameText(c.name);
                      }}
                      className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--elevated)] hover:text-[var(--ink)]"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      title={t.nav.delete}
                      onClick={() => handleDelete(c)}
                      className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}
              {isOpen && hasChildren && renderTree(c.id, depth + 1)}
              {creatingParent === c.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitCreate();
                  }}
                  style={{ paddingLeft: `${24 + depth * 14}px` }}
                  className="py-1 pr-1.5"
                >
                  <input
                    autoFocus
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onBlur={commitCreate}
                    onKeyDown={(e) => e.key === 'Escape' && setCreatingParent(undefined)}
                    placeholder={t.library.collectionPrompt}
                    className="w-full rounded-md border border-[var(--accent)] bg-[var(--elevated)] px-2 py-1 text-[12.5px]"
                  />
                </form>
              )}
            </div>
          );
        })}
      </>
    );
  };

  return (
    <aside
      style={{ width }}
      className="flex h-full shrink-0 flex-col bg-[var(--shell)] select-none"
    >
      {/* Brand header */}
      <div className="flex items-center justify-between px-4 pt-5 pb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent)] text-[15px] font-bold text-[var(--accent-contrast)]"
            style={{ fontFamily: 'var(--font-reading-serif)' }}
          >
            L
          </div>
          <div>
            <div
              className="text-[17px] leading-none font-semibold tracking-[-0.02em] text-[var(--ink)]"
              style={{ fontFamily: 'var(--font-reading-serif)' }}
            >
              Lede
            </div>
            <div className="mt-0.5 text-[10.5px] text-[var(--ink-faint)]">{t.appTagline}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
          title="Switch language"
          className="rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          {lang === 'zh' ? 'EN' : '中'}
        </button>
      </div>

      {/* Scrollable navigation */}
      <nav className="lede-scroll flex-1 space-y-5 overflow-y-auto px-2.5 pb-4">
        <div className="space-y-0.5">
          {navItem(filter.kind === 'all', <Library className="h-4 w-4" />, t.nav.allPapers, counts.total, () =>
            onFilterChange({ kind: 'all' }),
          )}
          {navItem(filter.kind === 'starred', <Star className="h-4 w-4" />, t.nav.starred, counts.starred, () =>
            onFilterChange({ kind: 'starred' }),
          )}
          {navItem(
            filter.kind === 'status' && filter.status === 'reading',
            <BookOpen className="h-4 w-4" />,
            t.nav.reading,
            counts.reading,
            () => onFilterChange({ kind: 'status', status: 'reading' }),
          )}
          {navItem(
            filter.kind === 'status' && filter.status === 'unread',
            <Circle className="h-3.5 w-3.5" />,
            t.nav.unread,
            counts.unread,
            () => onFilterChange({ kind: 'status', status: 'unread' }),
          )}
          {navItem(
            filter.kind === 'status' && filter.status === 'done',
            <CheckCircle2 className="h-3.5 w-3.5" />,
            t.nav.done,
            counts.done,
            () => onFilterChange({ kind: 'status', status: 'done' }),
          )}
        </div>

        {/* Collections */}
        <div>
          <div className="mb-1 flex items-center justify-between px-2.5">
            <span className="text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--ink-faint)]">
              {t.nav.collections}
            </span>
            <button
              type="button"
              title={t.nav.newCollection}
              onClick={() => {
                setCreatingParent(null);
                setDraftName('');
              }}
              className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-0.5">
            {renderTree(null, 0)}
            {creatingParent === null && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  commitCreate();
                }}
                className="px-2 py-1"
              >
                <input
                  autoFocus
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitCreate}
                  onKeyDown={(e) => e.key === 'Escape' && setCreatingParent(undefined)}
                  placeholder={t.library.collectionPrompt}
                  className="w-full rounded-md border border-[var(--accent)] bg-[var(--elevated)] px-2.5 py-1 text-[12.5px]"
                />
              </form>
            )}
          </div>
        </div>

        {/* Tags */}
        {tags.length > 0 && (
          <div>
            <div className="mb-1.5 px-2.5 text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--ink-faint)]">
              {t.nav.tags}
            </div>
            <div className="flex flex-wrap gap-1.5 px-2">
              {tags.map((tg) => {
                const active = filter.kind === 'tag' && filter.name === tg.name;
                return (
                  <button
                    key={tg.id}
                    type="button"
                    onClick={() =>
                      onFilterChange(active ? { kind: 'all' } : { kind: 'tag', name: tg.name })
                    }
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'bg-[var(--shell-hover)] text-[var(--ink-secondary)] hover:bg-[var(--shell-active)]'
                    }`}
                  >
                    <Hash className="h-2.5 w-2.5 opacity-70" />
                    {tg.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      {/* Bottom utilities */}
      <div className="space-y-0.5 border-t border-[var(--border)] p-2.5">
        {updateInfo && (
          <div className="mb-1.5 flex items-center justify-between gap-1.5 rounded-lg border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-2.5 py-1.5 text-[12px] text-[var(--accent)]">
            <button
              type="button"
              onClick={onOpenSettings}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium hover:underline"
            >
              <ArrowUpCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {t.settings.newVersionLabel} v{updateInfo.latest_version}
              </span>
            </button>
            {onDismissUpdate && (
              <button
                type="button"
                title={t.settings.dismissUpdate}
                aria-label={t.settings.dismissUpdate}
                onClick={() => onDismissUpdate(updateInfo.latest_version)}
                className="shrink-0 rounded p-0.5 opacity-70 hover:bg-[var(--elevated)]/60 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
        {navItem(false, <BookMarked className="h-4 w-4" />, t.nav.vocabulary, vocabCount, onOpenVocab)}
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex flex-1 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <Settings className="h-4 w-4 text-[var(--ink-muted)]" />
            <span>{t.nav.settings}</span>
          </button>
          <div className="flex items-center gap-1 pr-1.5" aria-label={t.reader.theme}>
            {(
              [
                ['editorial', t.reader.themeEditorial, '#F8F7F2'],
                ['sepia', t.reader.themeSepia, '#F0E8D7'],
                ['mist', t.reader.themeMist, '#E5ECE2'],
                ['graphite', t.reader.themeGraphite, '#272925'],
              ] as const
            ).map(([id, label, swatch]) => (
              <button
                key={id}
                type="button"
                title={label}
                aria-label={label}
                onClick={() => onThemeChange(id)}
                style={{ backgroundColor: swatch }}
                className={`h-4 w-4 rounded-full border transition-transform ${
                  theme === id
                    ? 'scale-110 border-[var(--accent)] ring-2 ring-[var(--accent-ring)]'
                    : 'border-[var(--border-strong)] opacity-75 hover:opacity-100'
                }`}
              />
            ))}
          </div>
        </div>
      </div>
    </aside>
  );
}
