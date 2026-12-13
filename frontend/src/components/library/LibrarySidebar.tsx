import { useEffect, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import {
  ArrowUpCircle,
  BookMarked,
  ChevronDown,
  ChevronRight,
  CornerLeftUp,
  Folder,
  FolderPlus,
  Hash,
  Inbox,
  Library,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  Collection,
  CollectionColor,
  LibraryCounts,
  TagItem,
  ThemeId,
  UpdateCheckResult,
} from '../../api/types';
import { useI18n } from '../../i18n';
import { COLLECTION_COLORS, collectionColorHex } from './collectionColors';

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'uncategorized' }
  | { kind: 'starred' }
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
  onDropPaperToCollection: (paperId: string, collectionId: string) => void;
  onDropFilesToCollection: (files: File[], collectionId: string) => void;
  onMoveCollection: (collectionId: string, targetParentId: string | null) => void;
  onOpenVocab: () => void;
  onOpenSettings: () => void;
  vocabCount: number;
  updateInfo?: UpdateCheckResult | null;
  onDismissUpdate?: (version: string) => void;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
  uiZoom?: number;
  onUiZoomChange?: (next: number) => void;
}

interface MenuState {
  collection: Collection;
  x: number;
  y: number;
}

export function LibrarySidebar({
  width,
  filter,
  onFilterChange,
  counts,
  collections,
  tags,
  onRefresh,
  onDropPaperToCollection,
  onDropFilesToCollection,
  onMoveCollection,
  onOpenVocab,
  onOpenSettings,
  vocabCount,
  updateInfo = null,
  onDismissUpdate,
  theme,
  onThemeChange,
  uiZoom = 1,
  onUiZoomChange,
}: LibrarySidebarProps) {
  const { t, lang, setLang } = useI18n();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creatingParent, setCreatingParent] = useState<string | null | undefined>(undefined);
  const [draftName, setDraftName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null); // collectionId or '__root__'
  const [draggingColId, setDraggingColId] = useState<string | null>(null);

  const byParent = new Map<string | null, Collection[]>();
  const byId = new Map<string, Collection>();
  for (const c of collections) {
    byId.set(c.id, c);
    const key = c.parent_id ?? null;
    const list = byParent.get(key) ?? [];
    list.push(c);
    byParent.set(key, list);
  }

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const isDescendant = (ancestorId: string, candidateId: string): boolean => {
    let cur: string | null = candidateId;
    while (cur) {
      if (cur === ancestorId) return true;
      cur = byId.get(cur)?.parent_id ?? null;
    }
    return false;
  };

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

  const handleSetColor = async (c: Collection, color: CollectionColor) => {
    setMenu(null);
    await api.updateCollection(c.id, { color });
    onRefresh();
  };

  const handleDelete = async (c: Collection) => {
    setMenu(null);
    if (!window.confirm(t.library.deleteCollectionConfirm)) return;
    await api.deleteCollection(c.id);
    if (filter.kind === 'collection' && filter.id === c.id) {
      onFilterChange({ kind: 'all' });
    }
    onRefresh();
  };

  const openMenuAt = (e: MouseEvent, c: Collection) => {
    e.preventDefault();
    e.stopPropagation();
    const z = uiZoom || 1;
    const menuW = 204;
    const menuH = 236;
    const vw = window.innerWidth / z;
    const vh = window.innerHeight / z;
    const x = Math.min(Math.max(8, e.clientX / z), Math.max(8, vw - menuW - 8));
    const y = Math.min(Math.max(8, e.clientY / z), Math.max(8, vh - menuH - 8));
    setMenu({ collection: c, x, y });
  };

  const handleDropOnCollection = (e: DragEvent, targetColId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverId(null);
    const paperId = e.dataTransfer.getData('application/x-lede-paper');
    if (paperId) {
      onDropPaperToCollection(paperId, targetColId);
      return;
    }
    const colId = e.dataTransfer.getData('application/x-lede-collection');
    if (colId && colId !== targetColId && !isDescendant(colId, targetColId)) {
      onMoveCollection(colId, targetColId);
      return;
    }
    const pdfs = Array.from(e.dataTransfer.files).filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (pdfs.length > 0) {
      onDropFilesToCollection(pdfs, targetColId);
    }
  };

  const handleDropToRoot = (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverId(null);
    const colId = e.dataTransfer.getData('application/x-lede-collection');
    if (colId) {
      onMoveCollection(colId, null);
    }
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
      <div className={depth > 0 ? 'ml-3.5 border-l border-[var(--border)] pl-1.5' : ''}>
        {nodes.map((c) => {
          const children = byParent.get(c.id) ?? [];
          const hasChildren = children.length > 0;
          const isOpen = !collapsed.has(c.id);
          const isActive = filter.kind === 'collection' && filter.id === c.id;
          const isDropTarget = dragOverId === c.id;
          const dotHex = collectionColorHex(c.color);

          return (
            <div key={c.id}>
              {renamingId === c.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitRename();
                  }}
                  className="px-1.5 py-0.5"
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
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-lede-collection', c.id);
                    e.dataTransfer.effectAllowed = 'move';
                    setDraggingColId(c.id);
                  }}
                  onDragEnd={() => {
                    setDraggingColId(null);
                    setDragOverId(null);
                  }}
                  onDragOver={(e) => {
                    if (draggingColId && (draggingColId === c.id || isDescendant(draggingColId, c.id))) {
                      return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragOverId !== c.id) setDragOverId(c.id);
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    if (dragOverId === c.id) setDragOverId(null);
                  }}
                  onDrop={(e) => handleDropOnCollection(e, c.id)}
                  onContextMenu={(e) => openMenuAt(e, c)}
                  className={`group flex items-center rounded-lg px-1.5 text-[13px] transition-colors ${
                    isDropTarget
                      ? 'bg-[var(--accent-soft)] text-[var(--ink)] ring-1 ring-[var(--accent)]'
                      : isActive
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
                    {dotHex ? (
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: dotHex }}
                      />
                    ) : (
                      <Folder
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isActive ? 'text-[var(--accent)]' : 'text-[var(--ink-muted)]'
                        }`}
                      />
                    )}
                    <span className="truncate">{c.name}</span>
                  </button>
                  <span className="ml-1 text-[11.5px] tabular-nums text-[var(--ink-faint)] group-hover:hidden">
                    {c.paper_count > 0 ? c.paper_count : ''}
                  </span>
                  <button
                    type="button"
                    aria-label="Collection actions"
                    onClick={(e) => openMenuAt(e, c)}
                    className="hidden rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--elevated)] hover:text-[var(--ink)] group-hover:flex"
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              {isOpen && hasChildren && renderTree(c.id, depth + 1)}
              {creatingParent === c.id && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commitCreate();
                  }}
                  className="ml-5 border-l border-[var(--border)] py-1 pr-1.5 pl-2.5"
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
      </div>
    );
  };

  return (
    <aside
      style={{ width }}
      className="flex h-full shrink-0 flex-col bg-[var(--shell)] select-none"
    >
      {/* Brand header */}
      <div className="flex items-center justify-between px-4 pt-4 pb-3.5">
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
          {navItem(
            filter.kind === 'uncategorized',
            <Inbox className="h-4 w-4" />,
            t.nav.uncategorized,
            counts.uncategorized ?? 0,
            () => onFilterChange({ kind: 'uncategorized' }),
          )}
          {navItem(filter.kind === 'starred', <Star className="h-4 w-4" />, t.nav.starred, counts.starred, () =>
            onFilterChange({ kind: 'starred' }),
          )}
        </div>

        {/* Collections — primary focus */}
        <div>
          <div
            onDragOver={(e) => {
              if (!draggingColId) return;
              e.preventDefault();
              e.stopPropagation();
              if (dragOverId !== '__root__') setDragOverId('__root__');
            }}
            onDragLeave={() => {
              if (dragOverId === '__root__') setDragOverId(null);
            }}
            onDrop={handleDropToRoot}
            className={`mb-1 flex items-center justify-between rounded-md px-2.5 py-1 transition-colors ${
              dragOverId === '__root__' ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]' : ''
            }`}
          >
            <span className="text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--ink-faint)]">
              {dragOverId === '__root__' ? t.nav.dropToRoot : t.nav.collections}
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
            {collections.length === 0 && creatingParent !== null ? (
              <button
                type="button"
                onClick={() => {
                  setCreatingParent(null);
                  setDraftName('');
                }}
                className="flex w-full items-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] px-2.5 py-2 text-left text-[12px] text-[var(--ink-muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--ink)]"
              >
                <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate">{t.nav.emptyCollections}</span>
              </button>
            ) : (
              renderTree(null, 0)
            )}
            {creatingParent === null && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  commitCreate();
                }}
                className="px-1.5 py-1"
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
        {onUiZoomChange && (
          <div
            title={t.library.uiZoomHint}
            className="flex items-center justify-between rounded-lg px-2.5 py-1 text-[12px] text-[var(--ink-muted)]"
          >
            <span>{t.library.uiZoomLabel}</span>
            <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
              <button
                type="button"
                aria-label="Zoom out UI"
                disabled={uiZoom <= 0.85}
                onClick={() => onUiZoomChange(Math.max(0.85, Number((uiZoom - 0.05).toFixed(2))))}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
              >
                <Minus className="h-3 w-3" />
              </button>
              <button
                type="button"
                title={t.library.uiZoomReset}
                onClick={() => onUiZoomChange(1)}
                className="min-w-[38px] rounded px-1 text-center text-[11px] font-medium tabular-nums text-[var(--ink)] hover:bg-[var(--shell-hover)]"
              >
                {Math.round(uiZoom * 100)}%
              </button>
              <button
                type="button"
                aria-label="Zoom in UI"
                disabled={uiZoom >= 1.3}
                onClick={() => onUiZoomChange(Math.min(1.3, Number((uiZoom + 0.05).toFixed(2))))}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}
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
                ['editorial', t.reader.themeEditorial, '#FDFCFA'],
                ['sepia', t.reader.themeSepia, '#FAF6EC'],
                ['mist', t.reader.themeMist, '#F7FAF6'],
                ['graphite', t.reader.themeGraphite, '#242522'],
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

      {/* Collection context menu */}
      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-52 rounded-xl border border-[var(--border)] bg-[var(--elevated)] p-1.5 text-[12.5px] shadow-[var(--shadow-popover)]"
        >
          <button
            type="button"
            onClick={() => {
              const target = menu.collection;
              setMenu(null);
              setCollapsed((prev) => {
                const next = new Set(prev);
                next.delete(target.id);
                return next;
              });
              setCreatingParent(target.id);
              setDraftName('');
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {t.nav.newSubCollection}
          </button>
          <button
            type="button"
            onClick={() => {
              const target = menu.collection;
              setMenu(null);
              setRenamingId(target.id);
              setRenameText(target.name);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
          >
            <Pencil className="h-3.5 w-3.5" />
            {t.nav.rename}
          </button>
          {menu.collection.parent_id !== null && (
            <button
              type="button"
              onClick={() => {
                const target = menu.collection;
                setMenu(null);
                onMoveCollection(target.id, null);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <CornerLeftUp className="h-3.5 w-3.5" />
              {t.nav.moveToRoot}
            </button>
          )}
          <div className="my-1 border-t border-[var(--border)]" />
          <div className="px-2.5 py-1">
            <div className="mb-1.5 text-[11px] text-[var(--ink-faint)]">{t.nav.collectionColor}</div>
            <div className="flex items-center gap-1.5">
              {COLLECTION_COLORS.map((swatch) => {
                const selected = (menu.collection.color || '') === swatch.id;
                return (
                  <button
                    key={swatch.id || 'none'}
                    type="button"
                    title={lang === 'en' ? swatch.labelEn : swatch.labelZh}
                    onClick={() => handleSetColor(menu.collection, swatch.id)}
                    style={swatch.hex ? { backgroundColor: swatch.hex } : undefined}
                    className={`h-4 w-4 rounded-full border transition-transform ${
                      swatch.hex ? 'border-transparent' : 'border-[var(--border-strong)] bg-[var(--surface)]'
                    } ${selected ? 'scale-115 ring-2 ring-[var(--accent-ring)]' : 'opacity-80 hover:opacity-100'}`}
                  />
                );
              })}
            </div>
          </div>
          <div className="my-1 border-t border-[var(--border)]" />
          <button
            type="button"
            onClick={() => handleDelete(menu.collection)}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--danger)] hover:bg-[var(--danger-soft)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t.nav.delete}
          </button>
        </div>
      )}
    </aside>
  );
}
