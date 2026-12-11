import { useId, useRef } from 'react';
import {
  ArrowLeft,
  BookMarked,
  Columns2,
  Download,
  ExternalLink,
  FileText,
  ListTree,
  MoreHorizontal,
  SlidersHorizontal,
  StickyNote,
  Type,
} from 'lucide-react';
import type { BionicPrefs, BionicPreset, ThemeId } from '../../api/types';
import { PRESET_RATIOS, READING_FONT_PRESETS, resolveReadingFont } from '../../bionic/fixation';
import { useI18n } from '../../i18n';

interface ReaderTopBarProps {
  paperId: string;
  title: string;
  currentPage: number;
  pageCount: number;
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
  onEditMeta: () => void;
  onViewExtractedText: () => void;
}

export function ReaderTopBar({
  paperId,
  title,
  currentPage,
  pageCount,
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
  onEditMeta,
  onViewExtractedText,
}: ReaderTopBarProps) {
  const { t, lang } = useI18n();
  const activeFontId = resolveReadingFont(prefs.fontFamily).id;
  const typoId = useId();
  const moreId = useId();
  const moreRef = useRef<HTMLDivElement | null>(null);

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

  const closeMore = () => {
    try {
      (moreRef.current as HTMLElement & { hidePopover?: () => void })?.hidePopover?.();
    } catch {
      // ignore if already hidden
    }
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
          type="button"
          {...({ popoverTarget: typoId } as Record<string, string>)}
          title={t.reader.typography}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <Type className="h-4 w-4" />
        </button>
        <div
          id={typoId}
          {...({ popover: 'auto' } as Record<string, string>)}
          className="lede-popover lede-popover-anchored w-[348px] p-4"
        >
          <div className="space-y-4 text-[12.5px]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--ink)]">{t.reader.typography}</span>
            </div>

            {/* Theme */}
            <div>
              <span className="mb-1.5 block text-[11.5px] text-[var(--ink-muted)]">{t.reader.theme}</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['editorial', t.reader.themeEditorial, '#FAF9F5', '#1C1B19'],
                    ['sepia', t.reader.themeSepia, '#F4EEE1', '#241F19'],
                    ['graphite', t.reader.themeGraphite, '#262421', '#E7E2D8'],
                  ] as const
                ).map(([id, label, bg, fg]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onThemeChange(id)}
                    style={{ backgroundColor: bg, color: fg }}
                    className={`rounded-lg border py-1.5 text-[11.5px] font-medium ${
                      theme === id ? 'border-[var(--accent)] ring-2 ring-[var(--accent-ring)]' : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Academic font presets */}
            <div>
              <span className="mb-1.5 block text-[11.5px] text-[var(--ink-muted)]">{t.reader.font}</span>
              <div className="grid grid-cols-2 gap-1.5">
                {READING_FONT_PRESETS.map((fp) => {
                  const active = activeFontId === fp.id;
                  return (
                    <button
                      key={fp.id}
                      type="button"
                      onClick={() => onPrefsChange({ ...prefs, fontFamily: fp.id })}
                      className={`flex items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)]'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span
                        className="text-[16px] leading-none font-medium text-[var(--ink)]"
                        style={{ fontFamily: fp.cssVar }}
                      >
                        Aa
                      </span>
                      <span className="min-w-0 leading-tight">
                        <span className="block truncate text-[11.5px] font-medium text-[var(--ink)]">
                          {fp.name}
                        </span>
                        <span className="block truncate text-[10px] text-[var(--ink-faint)]">
                          {lang === 'en' ? fp.subEn : fp.subZh}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sliders */}
            <div className="space-y-2.5">
              <label className="block">
                <div className="mb-1 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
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
                  className="w-full"
                />
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>{t.reader.tailDimming}</span>
                  <span className="tabular-nums text-[var(--ink-faint)]">{Math.round(prefs.tailOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={52}
                  max={100}
                  value={Math.round(prefs.tailOpacity * 100)}
                  onChange={(e) => onPrefsChange({ ...prefs, tailOpacity: Number(e.target.value) / 100 })}
                  className="w-full"
                />
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                  <span>{t.reader.fontSize}</span>
                  <span className="tabular-nums text-[var(--ink-faint)]">{prefs.fontSize}px</span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={24}
                  value={prefs.fontSize}
                  onChange={(e) => onPrefsChange({ ...prefs, fontSize: Number(e.target.value) })}
                  className="w-full"
                />
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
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
                  className="w-full"
                />
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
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
                  className="w-full"
                />
              </label>
            </div>

            {/* Skip toggles */}
            <div className="space-y-2 border-t border-[var(--border)] pt-3">
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={prefs.skipStopwords}
                  onChange={(e) => onPrefsChange({ ...prefs, skipStopwords: e.target.checked })}
                />
                <span>{t.reader.skipStopwords}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={prefs.skipAcronyms}
                  onChange={(e) => onPrefsChange({ ...prefs, skipAcronyms: e.target.checked })}
                />
                <span>{t.reader.skipAcronyms}</span>
              </label>
            </div>

            <p className="border-t border-[var(--border)] pt-2.5 text-[11px] leading-relaxed text-[var(--ink-faint)]">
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

        {/* Overflow actions button group inside native popover (deliberately no ARIA menu role) */}
        <button
          type="button"
          {...({ popoverTarget: moreId } as Record<string, string>)}
          title={t.reader.more}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
        <div
          ref={moreRef}
          id={moreId}
          {...({ popover: 'auto' } as Record<string, string>)}
          className="lede-popover lede-popover-anchored w-48 p-1.5"
        >
          <div className="flex flex-col text-[12.5px]">
            <button
              type="button"
              onClick={() => {
                closeMore();
                onOpenVocab();
              }}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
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
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {t.library.editMeta}
            </button>
            <a
              href={`/api/papers/${encodeURIComponent(paperId)}/export`}
              download
              onClick={closeMore}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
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
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <FileText className="h-3.5 w-3.5" />
              {t.reader.viewText}
            </button>
            <a
              href={`/api/papers/${encodeURIComponent(paperId)}/pdf`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={closeMore}
              className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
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
