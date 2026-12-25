import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  BookMarked,
  BookOpenText,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HelpCircle,
  Maximize2,
  Minimize2,
  Minus,
  MoreHorizontal,
  NotebookPen,
  PanelLeft,
  Plus,
  RotateCw,
  Search,
  Settings,
  SlidersHorizontal,
} from 'lucide-react';
import type { BionicPrefs, BionicPreset, ReadingAlign, ReadingStatus, ThemeId } from '../../api/types';
import { DEFAULT_BIONIC_PREFS, PRESET_RATIOS } from '../../bionic/fixation';
import { readerSize } from './readerZoom';
import { MAX_WIDTH, setWidthPreference, widthPreference } from './readerWidth';
import { PaperTones } from '../ui/PaperTones';
import { PAPER_COLORS } from '../ui/paperPalette';
import { useCustomPaper } from '../ui/usePaperTheme';
import { ReadingFonts } from '../ui/ReadingFonts';
import { ReaderUpdateBadge } from '../updates/UpdateNotices';
import { BionicPreview, type PreviewSource } from './BionicPreview';
import { PageNumber } from './PageNumber';
import { useI18n } from '../../i18n';

interface ReaderTopBarProps {
  paperId: string;
  title: string;
  readingStatus?: ReadingStatus;
  onCycleStatus?: () => void;
  currentPage: number;
  pageCount: number;
  onJumpPage: (page: number) => void;
  onPreviousPage?: () => void;
  onNextPage?: () => void;
  isSample?: boolean;
  tocOpen: boolean;
  onToggleToc: () => void;
  pdfOpen: boolean;
  onTogglePdf: () => void;
  notesOpen: boolean;
  unsavedNote?: boolean;
  onToggleNotes: () => void;
  focusMode: boolean;
  onToggleFocus: () => void;
  onOpenFind: () => void;
  highlightCount: number;
  prefs: BionicPrefs;
  previewSource: PreviewSource;
  onPrefsChange: (next: BionicPrefs) => void;
  pageWidth: { percent: number; min: number };
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
  onBack: () => void;
  onOpenVocab: () => void;
  onOpenSettings: () => void;
  onEditMeta: () => void;
  onCopyBibtex?: () => void;
  onReparse: () => void;
  onExportMd: () => void;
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
  const available = Math.max(90, window.innerHeight - r.bottom - 20);
  panel.style.setProperty('--type-space', available + 'px');
  if (!panel.classList.contains('lede-typography')) {
    panel.style.maxHeight = available + 'px';
    panel.style.overflowY = 'auto';
  }
}

export function ReaderTopBar({
  paperId,
  title,
  readingStatus,
  onCycleStatus,
  currentPage,
  onJumpPage,
  pageCount,
  onPreviousPage,
  onNextPage,
  isSample = false,
  tocOpen,
  onToggleToc,
  pdfOpen,
  onTogglePdf,
  notesOpen,
  unsavedNote,
  onToggleNotes,
  focusMode,
  onToggleFocus,
  onOpenFind,
  highlightCount,
  prefs,
  previewSource,
  onPrefsChange,
  pageWidth,
  theme,
  onThemeChange,
  onBack,
  onOpenVocab,
  onOpenSettings,
  onEditMeta,
  onCopyBibtex,
  onReparse,
  onExportMd,
  onViewExtractedText,
  onOpenShortcuts,
}: ReaderTopBarProps) {
  const { t, lang } = useI18n();
  const customPaper = useCustomPaper();
  const activeSwatch = theme === 'custom' ? (customPaper ?? PAPER_COLORS.editorial) : PAPER_COLORS[theme];
  const typoId = useId();
  const moreId = useId();
  const typoBtnRef = useRef<HTMLButtonElement | null>(null);
  const typoRef = useRef<PopoverEl | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreRef = useRef<PopoverEl | null>(null);
  const [typoOpen, setTypoOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const [fontPane, setFontPane] = useState<'page' | 'font' | 'paper' | 'bionic'>('font');
  const zh = lang === 'zh';
  const manualWidth = widthPreference(prefs);
  const widthPresets: [number | undefined, string][] = prefs.columns === 'two'
    ? [[50, zh ? '紧凑' : 'Compact'], [undefined, zh ? '舒适' : 'Comfort'], [92, zh ? '宽幅' : 'Wide']]
    : [[undefined, zh ? '按行宽' : 'Line length'], [76, '76%'], [92, '92%']];
  const currentAlign: ReadingAlign = prefs.textAlign ?? 'auto';

  const syncPositions = useCallback(() => {
    if (typoOpen) placeUnderButton(typoBtnRef.current, typoRef.current, 384);
    if (moreOpen) placeUnderButton(moreBtnRef.current, moreRef.current, 212);
  }, [typoOpen, moreOpen]);

  useEffect(() => {
    const tEl = typoRef.current;
    const mEl = moreRef.current;
    const onTypoToggle = (e: Event) => {
      const open = (e as ToggleEvent).newState === 'open';
      setTypoOpen(open);
      if (open) placeUnderButton(typoBtnRef.current, tEl, 384);
    };
    const onMoreToggle = (e: Event) => {
      const open = (e as ToggleEvent).newState === 'open';
      setMoreOpen(open);
      if (open) placeUnderButton(moreBtnRef.current, mEl, 212);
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

  const openPane = (event: MouseEvent<HTMLButtonElement>, next: typeof fontPane) => {
    // Native invokers handle light dismiss and return keyboard focus. When
    // switching tabs keep the same popover open instead of toggling it shut.
    if (typoOpen && fontPane !== next) event.preventDefault();
    setFontPane(next);
    placeUnderButton(typoBtnRef.current, typoRef.current, 384);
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

  const stepFontSize = (delta: number) => {
    const next = readerSize(prefs.fontSize + delta);
    onPrefsChange({ ...prefs, fontSize: next });
  };

  const statusLabel =
    readingStatus === 'done'
      ? t.library.statusDone
      : readingStatus === 'reading'
        ? t.library.statusReading
        : t.library.statusUnread;

  const presets = (
    <div
      role="group"
      aria-label={zh ? '词首加粗' : 'Word emphasis'}
      className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5"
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
            aria-pressed={active}
            title={zh ? '词首加粗 · ' + label : 'Word emphasis · ' + label}
            onClick={() => selectPreset(id)}
            className={`rounded-md px-2 py-1 text-[12px] leading-none transition-colors ${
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
  );

  return (
    <header className="lede-reader-tools z-20 flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--shell)]/95 px-3 py-1 backdrop-blur-sm select-none">
      {/* Left: home, TOC, section, status pill, page badge */}
      <div className="lede-document-label flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          onClick={onBack}
          title={t.reader.back}
          className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden xl:inline">{t.reader.back}</span>
        </button>
        <button
          type="button"
          onClick={onToggleToc}
          title={t.reader.toc}
          aria-label={t.reader.toc}
          aria-pressed={tocOpen}
          className="lede-tb-btn min-h-8 min-w-8 shrink-0"
        >
          <PanelLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border-strong)]" />
        <span className="truncate text-[13px] font-medium text-[var(--ink)]" title={title}>
          {title}
        </span>
        {readingStatus && onCycleStatus && (
          <button
            type="button"
            onClick={onCycleStatus}
            title={t.meta.status}
            className={`ml-1 hidden shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors lg:inline-flex ${
              readingStatus === 'done'
                ? 'border-[var(--accent)]/30 bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
            }`}
          >
            {statusLabel}
          </button>
        )}
        {pageCount > 0 && (
          <div className="lede-page-turn" role="group" aria-label={zh ? '翻页' : 'Page navigation'}>
            <button type="button" className="lede-tb-btn" disabled={!onPreviousPage} onClick={onPreviousPage}
              title={zh ? '上一页' : 'Previous page'} aria-label={zh ? '上一页' : 'Previous page'}>
              <ChevronLeft size={16} />
            </button>
            <PageNumber page={currentPage + 1} total={pageCount} onJump={onJumpPage} />
            <button type="button" className="lede-tb-btn" disabled={!onNextPage} onClick={onNextPage}
              title={zh ? '下一页' : 'Next page'} aria-label={zh ? '下一页' : 'Next page'}>
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </div>

      {/* Right: grouped reading toolbar */}
      <div role="toolbar" aria-label={zh ? '阅读工具栏' : 'Reader controls'} className="flex shrink-0 items-center gap-1">
        {/* Group 1: Active paper tone swatch, Typography popover (Aa), Find */}
        <div role="group" aria-label={zh ? '排版和搜索' : 'Reading layout and search'} className="flex items-center gap-0.5">
          <button
            type="button"
            className="lede-tb-btn min-h-8 gap-1 px-1.5"
            aria-controls={typoId}
            popoverTarget={typoId}
            aria-expanded={typoOpen && fontPane === 'paper'}
            onClick={event => openPane(event, 'paper')}
            title={zh ? '切换纸色与自定义配色' : 'Paper tone & custom colors'}
            aria-label={zh ? '切换纸色与自定义配色' : 'Paper tone & custom colors'}
          >
            <span
              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-[var(--border-strong)] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)]"
              style={{ backgroundColor: activeSwatch.paper }}
              aria-hidden="true"
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: activeSwatch.accent }} />
            </span>
            <ChevronDown className="h-3 w-3 text-[var(--ink-muted)]" aria-hidden="true" />
          </button>

          <button
            ref={typoBtnRef}
            type="button"
            popoverTarget={typoId}
            onClick={event => openPane(event, typoOpen ? fontPane : 'page')}
            aria-controls={typoId}
            aria-expanded={typoOpen}
            title={t.reader.typography + ' · ' + t.reader.appearance}
            aria-label={t.reader.typography}
            className={`inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-[12.5px] font-medium transition-colors ${
              typoOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
            }`}
          >
            <span style={{ fontFamily: 'var(--font-reading-stix)' }} className="text-[16px] font-semibold">
              Aa
            </span>
            <span className="hidden text-[12px] sm:inline">{zh ? '排版' : 'Type'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenFind}
            title={t.reader.findInPaper}
            aria-label={t.reader.findInPaper}
            className="lede-tb-btn min-h-8 min-w-8"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Typography & paper tuning popover */}
        <div
          ref={typoRef}
          id={typoId}
          {...({ popover: 'auto' } as Record<string, string>)}
          className="lede-popover lede-typography"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 pt-2">
            <div className="lede-pane-switch" role="group" aria-label={t.reader.typography}>
              <button type="button" aria-pressed={fontPane === 'page'} onClick={() => setFontPane('page')}>
                {zh ? '排版' : 'Layout'}
              </button>
              <button type="button" aria-pressed={fontPane === 'font'} onClick={() => setFontPane('font')}>
                {zh ? '字体' : 'Font'}
              </button>
              <button type="button" aria-pressed={fontPane === 'paper'} onClick={() => setFontPane('paper')}>
                {t.reader.theme}
              </button>
              <button type="button" aria-pressed={fontPane === 'bionic'} onClick={() => setFontPane('bionic')}>
                {zh ? '词首加粗' : 'Emphasis'}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                const defaults = DEFAULT_BIONIC_PREFS;
                if (fontPane === 'paper') onThemeChange('editorial');
                else if (fontPane === 'font') onPrefsChange({ ...prefs, fontFamily: defaults.fontFamily, fontSize: defaults.fontSize });
                else if (fontPane === 'bionic') onPrefsChange({ ...prefs, preset: defaults.preset, lastActivePreset: defaults.lastActivePreset,
                  ratio: defaults.ratio, tailOpacity: defaults.tailOpacity, skipStopwords: defaults.skipStopwords, skipAcronyms: defaults.skipAcronyms });
                else onPrefsChange({ ...prefs, columns: defaults.columns, lineHeight: defaults.lineHeight, textAlign: defaults.textAlign,
                  measure: defaults.measure, pageWidths: undefined, marginWheel: true });
              }}
              className="rounded-md px-1.5 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--accent)]"
            >
              {t.reader.resetPrefs}
            </button>
          </div>
          {fontPane === 'paper' ? (
            <div key="paper" className="lede-type-body lede-scroll overflow-y-auto p-4">
              {typoOpen && <PaperTones theme={theme} onChange={onThemeChange} />}
            </div>
          ) : fontPane === 'page' || fontPane === 'font' ? (
            <div key={fontPane} className="lede-type-body lede-scroll space-y-3.5 overflow-y-auto p-4 text-[12.5px]">
              {fontPane === 'page' && (
                <div>
                  <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-muted)]">
                    {zh ? '一键阅读风格' : 'Reading atmospheres'}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        {
                          id: 'academic',
                          label: zh ? '学术原版' : 'Academic',
                          desc: zh ? 'STIX · 白瓷' : 'STIX · Ivory',
                          swatch: PAPER_COLORS.editorial,
                          themeId: 'editorial' as ThemeId,
                          patch: { fontFamily: 'stix' as const, fontSize: 18, lineHeight: 1.7, preset: 'medium' as const, ...PRESET_RATIOS.medium },
                        },
                        {
                          id: 'book',
                          label: zh ? '长文护眼' : 'Book Warm',
                          desc: zh ? 'Literata · 暖纸' : 'Literata · Warm',
                          swatch: PAPER_COLORS.sepia,
                          themeId: 'sepia' as ThemeId,
                          patch: { fontFamily: 'literata' as const, fontSize: 18, lineHeight: 1.8, preset: 'light' as const, ...PRESET_RATIOS.light },
                        },
                        {
                          id: 'night',
                          label: zh ? '夜间深读' : 'Studio Night',
                          desc: zh ? 'Source · 墨夜' : 'Source · Dark',
                          swatch: PAPER_COLORS.graphite,
                          themeId: 'graphite' as ThemeId,
                          patch: { fontFamily: 'source' as const, fontSize: 18, lineHeight: 1.75, preset: 'light' as const, ...PRESET_RATIOS.light },
                        },
                      ]
                    ).map((scene) => {
                      const matched =
                        theme === scene.themeId &&
                        prefs.fontFamily === scene.patch.fontFamily &&
                        prefs.preset === scene.patch.preset;
                      return (
                        <button
                          key={scene.id}
                          type="button"
                          aria-pressed={matched}
                          onClick={() => {
                            onThemeChange(scene.themeId);
                            onPrefsChange({
                              ...prefs,
                              fontFamily: scene.patch.fontFamily,
                              fontSize: scene.patch.fontSize,
                              lineHeight: scene.patch.lineHeight,
                              preset: scene.patch.preset,
                              lastActivePreset: scene.patch.preset,
                              ratio: scene.patch.ratio,
                              tailOpacity: scene.patch.tailOpacity,
                            });
                          }}
                          className={`flex flex-col items-start gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                            matched
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent-ring)]'
                              : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <span className="flex w-full items-center justify-between gap-1">
                            <span className="text-[12px] font-medium text-[var(--ink)]">{scene.label}</span>
                            <span
                              className="h-3 w-3 shrink-0 rounded-full border border-black/15"
                              style={{ backgroundColor: scene.swatch.paper, boxShadow: `inset 0 0 0 2px ${scene.swatch.paper}, inset 0 0 0 4px ${scene.swatch.accent}` }}
                              aria-hidden="true"
                            />
                          </span>
                          <span className="text-[10.5px] leading-none text-[var(--ink-muted)]">{scene.desc}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quick Font Size stepper + Columns */}
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-muted)]">
                    {t.reader.fontSize}
                  </span>
                  <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
                    <button
                      type="button"
                      onClick={() => stepFontSize(-1)}
                      disabled={prefs.fontSize <= 13}
                      aria-label={zh ? '减小字号' : 'Decrease font size'}
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className="rounded-md px-2 py-1 text-[12.5px] font-medium tabular-nums hover:bg-[var(--shell-hover)]"
                      title={t.reader.zoomOsdReset} onClick={() => onPrefsChange({ ...prefs, fontSize: DEFAULT_BIONIC_PREFS.fontSize })}>
                      {prefs.fontSize} px
                    </button>
                    <button
                      type="button"
                      onClick={() => stepFontSize(1)}
                      disabled={prefs.fontSize >= 26}
                      aria-label={zh ? '增大字号' : 'Increase font size'}
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-muted)]">
                    {t.reader.layout}
                  </span>
                  <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
                    <button
                      type="button"
                      aria-pressed={prefs.columns === 'single'}
                      onClick={() => onPrefsChange({ ...prefs, columns: 'single' })}
                      className={`rounded-md py-1 text-[12px] font-medium transition-colors ${
                        prefs.columns === 'single'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {t.reader.layoutSingle}
                    </button>
                    <button
                      type="button"
                      aria-pressed={prefs.columns === 'two'}
                      onClick={() => onPrefsChange({ ...prefs, columns: 'two' })}
                      className={`rounded-md py-1 text-[12px] font-medium transition-colors ${
                        prefs.columns === 'two'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {t.reader.layoutTwo}
                    </button>
                  </div>
                </div>
              </div>

              {fontPane === 'font' ? (
                typoOpen && <ReadingFonts prefs={prefs} onChange={onPrefsChange} />
              ) : <>
              <section className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                <label className="block">
                  <span className="mb-1 flex items-center justify-between font-medium text-[var(--ink-secondary)]">
                    {t.reader.pageWidth}
                    <span className="tabular-nums text-[var(--accent)]">{pageWidth.percent}%</span>
                  </span>
                  <input className="lede-range" type="range" min={pageWidth.min} max={Math.max(pageWidth.percent, MAX_WIDTH)} step={1}
                    disabled={pageWidth.min >= MAX_WIDTH} value={pageWidth.percent}
                    onChange={e => onPrefsChange(setWidthPreference(prefs, Number(e.target.value)))} />
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {widthPresets.map(([value, label]) => (
                    <button type="button" key={label} aria-pressed={manualWidth === value}
                      className="lede-tb-btn min-h-8 text-[12px]" disabled={value !== undefined &&
                        (pageWidth.min >= MAX_WIDTH || (prefs.columns === 'single' && value < pageWidth.min))}
                      onClick={() => onPrefsChange(setWidthPreference(prefs, value))}>{label}</button>
                  ))}
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink-secondary)]" title={t.reader.widthReset}>
                  <input type="checkbox" checked={prefs.marginWheel !== false}
                    onChange={e => onPrefsChange({ ...prefs, marginWheel: e.target.checked })} />
                  {t.reader.marginHint}
                </label>
              </section>
              {/* Alignment toggle */}
              <div>
                <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--ink-muted)]">
                  {t.reader.alignLabel}
                </span>
                <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 text-[11.5px]">
                  {(
                    [
                      ['auto', t.reader.alignAuto, t.reader.alignAutoHint],
                      ['justify', t.reader.alignJustify, t.reader.alignJustify],
                      ['left', t.reader.alignLeft, t.reader.alignLeft],
                    ] as const
                  ).map(([id, label, tip]) => (
                    <button
                      key={id}
                      type="button"
                      title={tip}
                      aria-pressed={currentAlign === id}
                      onClick={() => onPrefsChange({ ...prefs, textAlign: id })}
                      className={`rounded-md px-1.5 py-1 font-medium transition-colors ${
                        currentAlign === id
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Fine ergonomic sliders */}
              <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <label className="block">
                  <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                    <span>{t.reader.lineHeight}</span>
                    <span className="tabular-nums text-[var(--ink-faint)]">{prefs.lineHeight.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={145}
                    max={210}
                    step={5}
                    value={Math.round(prefs.lineHeight * 100)}
                    onChange={(e) => onPrefsChange({ ...prefs, lineHeight: Number(e.target.value) / 100 })}
                    className="lede-range"
                  />
                </label>
                {prefs.columns === 'single' && manualWidth === undefined && (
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
              </>}
            </div>
          ) : (
            <div key="bionic" className="lede-type-body lede-scroll space-y-4 overflow-y-auto p-4 text-[12.5px]">
              {typoOpen && <BionicPreview source={previewSource} prefs={prefs} zh={zh} />}
              <div className="lede-preview-presets">
                {presets}
                <p className="lede-preview-hint">
                  {zh ? {
                    off: '保留原文排版，按 B 可重新开启。',
                    light: '重点强调长词，适合连续阅读。',
                    medium: '中长词稍加重，短词保持原样。',
                    heavy: '短词也会加粗，方便扫读。',
                  }[prefs.preset] : {
                    off: 'Plain text. Press B to turn emphasis back on.',
                    light: 'Focus on long words for sustained reading.',
                    medium: 'Emphasize longer words and leave short words plain.',
                    heavy: 'Include short words for a quicker scan.',
                  }[prefs.preset]}
                </p>
              </div>
              <div className="space-y-3">
                <label className="block">
                  <div className="mb-1.5 flex justify-between text-[11.5px] text-[var(--ink-secondary)]">
                    <span>{t.reader.fixationRatio}</span>
                    <span className="tabular-nums text-[var(--ink-faint)]">{Math.round(prefs.ratio * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={25}
                    max={60}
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
                    min={76}
                    max={100}
                    value={Math.round(Math.max(0.76, Math.min(1, prefs.tailOpacity)) * 100)}
                    onChange={(e) => onPrefsChange({ ...prefs, preset: prefs.preset === 'off' ? prefs.lastActivePreset : prefs.preset, tailOpacity: Number(e.target.value) / 100 })}
                    className="lede-range"
                  />
                </label>
              </div>

              {/* Skip toggles */}
              <div className="space-y-2 pt-0.5">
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
            </div>
          )}
        </div>

        <span role="separator" aria-orientation="vertical" className="mx-0.5 h-4 w-px bg-[var(--border-strong)]" />

        <button type="button" onClick={() => onOpenVocab()} title={t.reader.openVocab} aria-label={t.reader.openVocab}
          className="lede-tb-btn min-h-8 gap-1.5 px-2 text-[12.5px] font-medium">
          <BookMarked size={15} /><span className="hidden lg:inline">{t.vocab.title}</span>
        </button>
        {/* Group 3: Split PDF, Notes, Focus Mode */}
        <div role="group" aria-label={zh ? '对照和笔记' : 'Panels'} className="flex items-center gap-1">
          <button
            type="button"
            onClick={onTogglePdf}
            aria-pressed={pdfOpen}
            title={`${t.reader.comparePdf} (P)`}
            className="lede-tb-btn min-h-8 gap-1.5 px-2.5 text-[12.5px] font-medium"
          >
            <BookOpenText className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">{t.reader.comparePdf}</span>
          </button>

          <button
            type="button"
            onClick={onToggleNotes}
            aria-pressed={notesOpen}
            title={`${t.reader.notes} (N)`}
            className="lede-tb-btn min-h-8 gap-1.5 px-2.5 text-[12.5px] font-medium"
          >
            <NotebookPen className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">{t.reader.notes}</span>
            {unsavedNote ? (
              <span role="status" className="text-[11px] font-semibold text-[var(--danger)]">
                {lang === 'zh' ? '未保存' : 'Unsaved'}
              </span>
            ) : highlightCount > 0 && (
              <span className="rounded-full bg-[var(--shell-active)] px-1.5 text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                {highlightCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleFocus}
            aria-pressed={focusMode}
            title={focusMode ? t.reader.exitFocusMode : t.reader.focusMode}
            aria-label={focusMode ? t.reader.exitFocusMode : t.reader.focusMode}
            className="lede-tb-btn min-h-8 min-w-8"
          >
            {focusMode ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>

        <span role="separator" aria-orientation="vertical" className="mx-0.5 h-4 w-px bg-[var(--border-strong)]" />

        <ReaderUpdateBadge />
        {/* Group 4: Settings, Overflow */}
        <div role="group" aria-label={zh ? '更多工具' : 'Utilities'} className="lede-tools-extra flex items-center gap-0.5">
          <button
            type="button"
            onClick={onOpenSettings}
            title={t.nav.settings}
            aria-label={t.nav.settings}
            className="lede-tb-btn min-h-8 min-w-8"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            ref={moreBtnRef}
            type="button"
            popoverTarget={moreId}
            onClick={() => placeUnderButton(moreBtnRef.current, moreRef.current, 212)}
            aria-expanded={moreOpen}
            aria-haspopup="menu"
            title={t.reader.more}
            aria-label={t.reader.more}
            className={`flex min-h-8 min-w-8 items-center justify-center rounded-lg transition-colors ${
              moreOpen
                ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
            }`}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          ref={moreRef}
          id={moreId}
          {...({ popover: 'auto' } as Record<string, string>)}
          className="lede-popover"
        >
          <div className="flex flex-col p-1.5 text-[12.5px]">
            <div className="lede-small-utilities">
              <button type="button" onClick={() => { closeMore(); onOpenSettings(); }}>
                <Settings className="size-3.5" />{t.nav.settings}
              </button>
              <hr className="my-1 border-[var(--border)]" />
            </div>
            <button
              type="button"
              onClick={() => {
                closeMore();
                onEditMeta();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              {t.library.editMeta}
            </button>
            {onCopyBibtex && (
              <button
                type="button"
                onClick={() => {
                  closeMore();
                  onCopyBibtex();
                }}
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                {zh ? '复制 BibTeX 引用' : 'Copy BibTeX citation'}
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
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              {t.reader.helpGuide}
              <kbd className="ml-auto rounded border border-[var(--border)] px-1 text-[10.5px] text-[var(--ink-faint)]">?</kbd>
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
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                {t.reader.reparsePdf}
              </button>
            )}
            <hr className="my-1 border-[var(--border)]" />
            <button
              type="button"
              onClick={() => {
                closeMore();
                onExportMd();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {t.reader.exportMd}
            </button>
            <button
              type="button"
              onClick={() => {
                closeMore();
                onViewExtractedText();
              }}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              {t.reader.viewText}
            </button>
            <a
              href={`/api/papers/${encodeURIComponent(paperId)}/pdf`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={closeMore}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[var(--ink-secondary)] no-underline hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              {t.reader.openPdf}
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
