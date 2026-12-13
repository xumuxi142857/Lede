import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  Keyboard,
  ListTree,
  MoreHorizontal,
  RectangleVertical,
  RotateCw,
  Settings,
  SlidersHorizontal,
  StickyNote,
  Type,
} from 'lucide-react';
import type { BionicPrefs, BionicPreset, ThemeId } from '../../api/types';
import { DEFAULT_BIONIC_PREFS, PRESET_RATIOS, READING_FONT_PRESETS, resolveReadingFont } from '../../bionic/fixation';
import { useI18n } from '../../i18n';

interface ReaderTopBarProps {
  paperId: string;
  title: string;
  currentPage: number;
  pageCount: number;
  isSample?: boolean;
  tocOpen: boolean;
  onToggleToc: () => void;
  pdfOpen: boolean;
  onTogglePdf: () => void;
  notesOpen: boolean;
  onToggleNotes: () => void;
  highlightCount: number;
  prefs: BionicPrefs;
  onPrefsChange: (next: BionicPrefs) => void;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
  onBack: () => void;
  onOpenVocab: () => void;
  onOpenSettings: () => void;
  onEditMeta: () => void;
  onReparse: () => void;
  onViewExtractedText: () => void;
  onOpenShortcuts: () => void;
}

type PopoverEl = HTMLDivElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
  togglePopover?: () => void;
};

function placeUnderButton(btn: HTMLButtonElement | null, panel: PopoverEl | null, preferredWidth: number) {
  if (!btn || !panel) return;
  const r = btn.getBoundingClientRect();
  const margin = 12;
  const w = Math.min(preferredWidth, window.innerWidth - margin * 2);
  const right = Math.max(margin, window.innerWidth - r.right);
  const leftEdge = window.innerWidth - right - w;
  const finalRight = leftEdge < margin ? Math.max(margin, window.innerWidth - margin - w) : right;
  panel.style.position = 'fixed';
  panel.style.inset = 'auto';
  panel.style.top = `${Math.round(r.bottom + 8)}px`;
  panel.style.right = `${Math.round(finalRight)}px`;
  panel.style.width = `${Math.round(w)}px`;
}

export function ReaderTopBar({
  paperId,
  title,
  currentPage,
  pageCount,
  isSample = false,
  tocOpen,
  onToggleToc,
  pdfOpen,
  onTogglePdf,
  notesOpen,
  onToggleNotes,
  highlightCount,
  prefs,
  onPrefsChange,
  theme,
  onThemeChange,
  onBack,
  onOpenVocab,
  onOpenSettings,
  onEditMeta,
  onReparse,
  onViewExtractedText,
  onOpenShortcuts,
}: ReaderTopBarProps) {
  const { t, lang } = useI18n();
  const typoId = useId();
  const moreId = useId();
  const typoBtnRef = useRef<HTMLButtonElement | null>(null);
  const typoRef = useRef<PopoverEl | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<PopoverEl | null>(null);
  const [typoOpen, setTypoOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const activeFontId = resolveReadingFont(prefs.fontFamily).id;

  const syncPositions = useCallback(() => {
    if (typoOpen) placeUnderButton(typoBtnRef.current, typoRef.current, 368);
    if (moreOpen) placeUnderButton(moreBtnRef.current, moreRef.current, 206);
  }, [typoOpen, moreOpen]);

  useEffect(() => {
    const tEl = typoRef.current;
    const mEl = moreRef.current;
    const onTypoToggle = (e: Event) => {
      const open = (e as ToggleEvent).newState === 'open';
      setTypoOpen(open);
      if (open) placeUnderButton(typoBtnRef.current, tEl, 368);
    };
    const onMoreToggle = (e: Event) => {
      const open = (e as ToggleEvent).newState === 'open';
      setMoreOpen(open);
      if (open) placeUnderButton(moreBtnRef.current, mEl, 206);
    };
    tEl?.addEventListener('toggle', onTypoToggle);
    mEl?.addEventListener('toggle', onMoreToggle);
    return () => {
      tEl?.removeEventListener('toggle', onTypoToggle);
      mEl?.removeEventListener('toggle', onMoreToggle);
    };
  }, []);

  useEffect(() => {
    if (!typoOpen && !moreOpen) return;
    window.addEventListener('resize', syncPositions);
    return () => window.removeEventListener('resize', syncPositions);
  }, [typoOpen, moreOpen, syncPositions]);

  const togglePopover = (btn: HTMLButtonElement | null, panel: PopoverEl | null, width: number) => {
    if (!panel) return;
    placeUnderButton(btn, panel, width);
    try {
      panel.togglePopover?.();
    } catch {
      const isOpen = panel.matches(':popover-open');
      if (isOpen) panel.hidePopover?.();
      else panel.showPopover?.();
    }
  };

  const closeMore = () => {
    try {
      moreRef.current?.hidePopover?.();
    } catch {
      // ignore if already hidden
    }
  };

  const selectPreset = (preset: BionicPreset) => {
    if (preset === 'off') {
      onPrefsChange({ ...prefs, preset: 'off' });
      return;
    }
    const cfg = PRESET_RATIOS[preset];
    onPrefsChange({
      ...prefs,
      preset,
      lastActivePreset: preset,
      ratio: cfg.ratio,
      tailOpacity: cfg.tailOpacity,
    });
  };

  return (
    <header className="z-20 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--shell)] px-3.5 select-none">
      {/* Left: back, TOC, title */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t.reader.back}</span>
        </button>
        <button
          type="button"
          onClick={onToggleToc}
          title={t.reader.toc}
          aria-pressed={tocOpen}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${
            tocOpen
              ? 'bg-[var(--shell-active)] text-[var(--accent)]'
              : 'text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <ListTree className="h-4 w-4" />
        </button>
        <span className="mx-1 h-4 w-px shrink-0 bg-[var(--border-strong)]" />
        <span className="truncate text-[13px] font-medium text-[var(--ink)]" title={title}>
          {title}
        </span>
        {pageCount > 0 && (
          <span className="ml-1 shrink-0 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--ink-faint)]">
            p.{currentPage + 1}/{pageCount}
          </span>
        )}
      </div>

      {/* Right: Bionic segmented pill, typography popover, PDF toggle, notes toggle, overflow */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div
          className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5"
          aria-label="Bionic reading preset"
        >
          {(
            [
              ['off', t.reader.bionicOff],
              ['light', t.reader.bionicLight],
              ['medium', t.reader.bionicMedium],
              ['heavy', t.reader.bionicHeavy],
            ] as const
          ).map(([id, label]) => {
            const active = prefs.preset === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => selectPreset(id)}
                className={`rounded-md px-2.5 py-1 text-[12px] transition-colors ${
                  active
                    ? 'bg-[var(--elevated)] font-semibold text-[var(--accent)] shadow-[var(--shadow-sm)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Typography & bionic tuning popover */}
        <button
          ref={typoBtnRef}
          type="button"
          onClick={() => togglePopover(typoBtnRef.current, typoRef.current, 368)}
          aria-expanded={typoOpen}
          title={t.reader.typography}
          className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            typoOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <Type className="h-4 w-4" />
        </button>
        <div
          ref={typoRef}
          id={typoId}
          {...({ popover: 'auto' } as Record<string, string>)}
          className="lede-popover"
        >
          <div className="lede-scroll max-h-[min(80vh,660px)] space-y-4 overflow-y-auto p-4.5 text-[12.5px]">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2.5">
              <span className="text-[13.5px] font-semibold text-[var(--ink)]">{t.reader.typography}</span>
              <button
                type="button"
                onClick={() => onPrefsChange({ ...DEFAULT_BIONIC_PREFS })}
                className="text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--accent)]"
              >
                {t.reader.resetPrefs}
              </button>
            </div>

            {/* Theme */}
            <div>
              <span className="mb-2 block text-[11.5px] font-medium text-[var(--ink-muted)]">{t.reader.theme}</span>
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    ['editorial', t.reader.themeEditorial, '#F8F7F2', '#222320'],
                    ['sepia', t.reader.themeSepia, '#F4EFE4', '#2A241D'],
                    ['mist', t.reader.themeMist, '#EEF2EC', '#1F2520'],
                    ['graphite', t.reader.themeGraphite, '#242522', '#D5D1C8'],
                  ] as const
                ).map(([id, label, bg, fg]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onThemeChange(id)}
                    style={{ backgroundColor: bg, color: fg }}
                    className={`rounded-lg border px-1.5 py-2 text-[12px] font-medium transition-shadow ${
                      theme === id
                        ? 'border-[var(--accent)] ring-2 ring-[var(--accent-ring)]'
                        : 'border-[var(--border-strong)] hover:opacity-90'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Single / Two column layout */}
            <div>
              <span className="mb-2 block text-[11.5px] font-medium text-[var(--ink-muted)]">{t.reader.layout}</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onPrefsChange({ ...prefs, columns: 'single' })}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-[12px] font-medium transition-colors ${
                    prefs.columns === 'single'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <RectangleVertical className="h-3.5 w-3.5" />
                  {t.reader.layoutSingle}
                </button>
                <button
                  type="button"
                  onClick={() => onPrefsChange({ ...prefs, columns: 'two' })}
                  className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-[12px] font-medium transition-colors ${
                    prefs.columns === 'two'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <Columns2 className="h-3.5 w-3.5" />
                  {t.reader.layoutTwo}
                </button>
              </div>
              {prefs.columns === 'two' && (
                <p className="mt-1 text-[11px] text-[var(--ink-faint)]">{t.reader.layoutNarrowHint}</p>
              )}
            </div>

            {/* Academic font presets */}
            <div>
              <span className="mb-2 block text-[11.5px] font-medium text-[var(--ink-muted)]">{t.reader.font}</span>
              <div className="grid grid-cols-2 gap-2">
                {READING_FONT_PRESETS.map((fp) => {
                  const active = activeFontId === fp.id;
                  return (
                    <button
                      key={fp.id}
                      type="button"
                      onClick={() => onPrefsChange({ ...prefs, fontFamily: fp.id })}
                      className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span
                        className="w-6 shrink-0 text-center text-[17px] leading-none font-medium text-[var(--ink)]"
                        style={{ fontFamily: fp.cssVar }}
                      >
                        Aa
                      </span>
                      <span className="min-w-0 leading-tight">
                        <span className="block truncate text-[12px] font-medium text-[var(--ink)]">{fp.name}</span>
                        <span className="mt-0.5 block truncate text-[10.5px] text-[var(--ink-faint)]">
                          {lang === 'en' ? fp.subEn : fp.subZh}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sliders */}
            <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <label className="block">
                <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>{t.reader.fixationRatio}</span>
                  <span className="tabular-nums text-[var(--ink-faint)]">{Math.round(prefs.ratio * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={25}
                  max={65}
                  value={Math.round(prefs.ratio * 100)}
                  onChange={(e) =>
                    onPrefsChange({
                      ...prefs,
                      preset: prefs.preset === 'off' ? prefs.lastActivePreset : prefs.preset,
                      ratio: Number(e.target.value) / 100,
                    })
                  }
                  className="lede-range"
                />
              </label>
              <label className="block">
                <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>{t.reader.tailDimming}</span>
                  <span className="tabular-nums text-[var(--ink-faint)]">{Math.round(prefs.tailOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={72}
                  max={100}
                  value={Math.round(Math.max(0.72, Math.min(1, prefs.tailOpacity)) * 100)}
                  onChange={(e) => onPrefsChange({ ...prefs, tailOpacity: Number(e.target.value) / 100 })}
                  className="lede-range"
                />
              </label>
              <label className="block">
                <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>{t.reader.fontSize}</span>
                  <span className="tabular-nums text-[var(--ink-faint)]">{prefs.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={14}
                  max={24}
                  value={prefs.fontSize}
                  onChange={(e) => onPrefsChange({ ...prefs, fontSize: Number(e.target.value) })}
                  className="lede-range"
                />
              </label>
              <label className="block">
                <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>{t.reader.lineHeight}</span>
                  <span className="tabular-nums text-[var(--ink-faint)]">{prefs.lineHeight.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={150}
                  max={220}
                  step={5}
                  value={Math.round(prefs.lineHeight * 100)}
                  onChange={(e) => onPrefsChange({ ...prefs, lineHeight: Number(e.target.value) / 100 })}
                  className="lede-range"
                />
              </label>
              {prefs.columns === 'single' && (
                <label className="block">
                  <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                    <span>{t.reader.measure}</span>
                    <span className="tabular-nums text-[var(--ink-faint)]">{prefs.measure}ch</span>
                  </div>
                  <input
                    type="range"
                    min={56}
                    max={84}
                    step={2}
                    value={prefs.measure}
                    onChange={(e) => onPrefsChange({ ...prefs, measure: Number(e.target.value) })}
                    className="lede-range"
                  />
                </label>
              )}
            </div>

            {/* Skip toggles */}
            <div className="space-y-2.5 pt-0.5">
              <label className="flex cursor-pointer items-center gap-2.5 text-[12px] text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={prefs.skipStopwords}
                  onChange={(e) => onPrefsChange({ ...prefs, skipStopwords: e.target.checked })}
                  className="h-3.5 w-3.5 rounded"
                />
                <span>{t.reader.skipStopwords}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 text-[12px] text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={prefs.skipAcronyms}
                  onChange={(e) => onPrefsChange({ ...prefs, skipAcronyms: e.target.checked })}
                  className="h-3.5 w-3.5 rounded"
                />
                <span>{t.reader.skipAcronyms}</span>
              </label>
            </div>

            <p className="border-t border-[var(--border)] pt-3 text-[11px] leading-relaxed text-[var(--ink-faint)]">
              {t.reader.shortcutHint}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onTogglePdf}
          aria-pressed={pdfOpen}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors ${
            pdfOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <Columns2 className="h-3.5 w-3.5" />
          <span className="hidden md:inline">{t.reader.comparePdf}</span>
        </button>

        <button
          type="button"
          onClick={onToggleNotes}
          aria-pressed={notesOpen}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors ${
            notesOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <StickyNote className="h-3.5 w-3.5" />
          <span className="hidden md:inline">{t.reader.notes}</span>
          {highlightCount > 0 && (
            <span className="rounded-full bg-[var(--shell-active)] px-1.5 text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
              {highlightCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={t.nav.settings}
          aria-label={t.nav.settings}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <Settings className="h-4 w-4" />
        </button>

        {/* Overflow actions button group inside native popover */}
        <button
          ref={moreBtnRef}
          type="button"
          onClick={() => togglePopover(moreBtnRef.current, moreRef.current, 206)}
          aria-expanded={moreOpen}
          title={t.reader.more}
          className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            moreOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
          }`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
        <div
          ref={moreRef}
          id={moreId}
          {...({ popover: 'auto' } as Record<string, string>)}
          className="lede-popover"
        >
          <div className="flex flex-col p-1.5 text-[12.5px]">
            <button
              type="button"
              onClick={() => {
                closeMore();
                onOpenVocab();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <BookMarked className="h-3.5 w-3.5" />
              {t.reader.openVocab}
            </button>
            <button
              type="button"
              onClick={() => {
                closeMore();
                onEditMeta();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {t.library.editMeta}
            </button>
            {!isSample && (
              <button
                type="button"
                onClick={() => {
                  closeMore();
                  onReparse();
                }}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
              >
                <RotateCw className="h-3.5 w-3.5" />
                {t.reader.reparsePdf}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                closeMore();
                onOpenShortcuts();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <Keyboard className="h-3.5 w-3.5" />
              {t.reader.shortcutsBtn}
            </button>
            <hr className="my-1 border-[var(--border)]" />
            <a
              href={`/api/papers/${encodeURIComponent(paperId)}/export`}
              download
              onClick={closeMore}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <Download className="h-3.5 w-3.5" />
              {t.reader.exportMd}
            </a>
            <button
              type="button"
              onClick={() => {
                closeMore();
                onViewExtractedText();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <FileText className="h-3.5 w-3.5" />
              {t.reader.viewText}
            </button>
            <a
              href={`/api/papers/${encodeURIComponent(paperId)}/pdf`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={closeMore}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t.reader.openPdf}
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
