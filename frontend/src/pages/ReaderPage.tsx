import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  CornerUpLeft,
  Languages,
  Loader2,
  MessageSquarePlus,
  Pin,
  Quote,
  RotateCcw,
  Search,
  Settings,
  Trash2,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ApiError, api } from '../api/client';
import type {
  ActiveCardField,
  BionicPrefs,
  BionicPreset,
  CardField,
  Collection,
  Highlight,
  HighlightColor,
  Paper,
  PaperBlock,
  PaperCard,
  PaperContent,
  PaperTocEntry,
  PinnedTranslation,
  ReadingStatus,
  ReferenceItem,
  SelectionTranslationResult,
  ThemeId,
  VocabEntry,
  WordTranslationResult,
} from '../api/types';
import { BIONIC_PREFS_VERSION, DEFAULT_BIONIC_PREFS, emphasisStyle, PRESET_RATIOS, resolveReadingFont } from '../bionic/fixation';
import { findSentenceAtOffset } from '../bionic/tokenizer';
import { extractCaptionFigureKey } from '../bionic/inlineParser';
import type { HighlightRange, VocabRange } from '../bionic/segmentMerger';
import { PaperMetaDrawer } from '../components/library/PaperMetaDrawer';
import { useNoteDraft } from '../components/notes/useNoteDraft';
import {
  BionicText,
  type ClickedCitationInfo,
  type ClickedFigureInfo,
  type ClickedHighlightInfo,
  type ClickedSentenceInfo,
  type ClickedWordInfo,
  type FindMatchSpan,
  type FootnoteInfo,
} from '../components/reader/BionicText';
import {
  CARD_FIELD_META,
  CARD_FIELD_ORDER,
  cardFieldLabel,
  cardToMarkdownOutline,
  normalizeCard,
} from '../components/knowledge/researchCardMeta';
import { NotesSidebar, type NotesSidebarTab } from '../components/reader/NotesSidebar';
import { PdfComparePane } from '../components/reader/PdfComparePane';
import { PaperPreview } from '../components/reader/PaperPreview';
import { PaperTocCard } from '../components/reader/PaperTocCard';
import { ReadingAside, recallSentence } from '../components/reader/ReadingAside';
import { MarkStyles } from '../components/reader/MarkStyles';
import { VocabNote } from '../components/notes/VocabNote';
import { contextParts } from './vocabContext';
import {
  affiliationStart,
  bylineIds,
  groupSpreadFlow,
  pageFootnotes,
  pageStarts,
  pageSuperscripts,
  resolvePaperTocTarget,
} from '../components/reader/paperLayout';
import { FigureActions } from '../components/reader/ReaderFigure';
import { ReaderOutline } from '../components/reader/ReaderOutline';
import { readerLayout, type Panel } from '../components/reader/readerLayout';
import { readingPosition, visibleLine } from '../components/reader/readingPosition';
import { readerSize, wheelSteps, zoomAnchor } from '../components/reader/readerZoom';
import { marginGesture, MAX_WIDTH, minWidthPercent, setWidthPreference, sheetWidth, WIDTH_STEP } from '../components/reader/readerWidth';
import { ReaderTopBar } from '../components/reader/ReaderTopBar';
import { ModalDialog } from '../components/ui/ModalDialog';
import { ResizableHandle } from '../components/ui/ResizableHandle';
import { ShortcutsModal } from '../components/ui/ShortcutsModal';
import { useI18n } from '../i18n';
import { speakEnglish } from '../utils/safeMarkdown';
import { captureSelectionAnchor, clampFloatingPosition, type SelectionAnchor } from '../utils/selectionAnchor';

interface ReaderPageProps {
  paperId: string;
  isActive?: boolean;
  initialBlockId?: string | null;
  initialVocabId?: string;
  initialPanel?: NotesSidebarTab | null;
  initialPdfOpen?: boolean;
  navSeq?: number;
  theme: ThemeId;
  onThemeChange: (next: ThemeId) => void;
  onBack: () => void;
  onOpenVocab: (id?: string) => void;
  onOpenSettings: (focusApiKey?: boolean) => void;
  onTitleLoaded?: (title: string) => void;
  onPaperDeleted?: () => void;
  showLlmGuide?: boolean;
}

const PRESET_ORDER: readonly BionicPreset[] = ['off', 'light', 'medium', 'heavy'];
const READING_ANCHOR = '.lede-word, .lede-spread-item, .lede-abstract, h1, h2, figure';
const NO_HIGHLIGHTS: readonly HighlightRange[] = [];
const NO_VOCAB: readonly VocabRange[] = [];
const NEXT_STATUS: Record<ReadingStatus, ReadingStatus> = {
  unread: 'reading',
  reading: 'done',
  done: 'unread',
};

const SWATCH_DOT: Record<HighlightColor, string> = {
  amber: 'var(--hl-amber-bar)',
  sage: 'var(--hl-sage-bar)',
  slate: 'var(--hl-slate-bar)',
  rose: 'var(--hl-rose-bar)',
};

function loadBionicPrefs(): BionicPrefs {
  try {
    const raw = localStorage.getItem('lede.bionicPrefs');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BionicPrefs>;
      if ((parsed.version ?? 1) < BIONIC_PREFS_VERSION) {
        // Migrate legacy defaults to bundled STIX Two Text variable font + softer optical weights.
        const migrated: BionicPrefs = {
          ...DEFAULT_BIONIC_PREFS,
          fontFamily: resolveReadingFont(parsed.fontFamily).id,
          columns: parsed.columns === 'two' ? 'two' : 'single',
          fontSize: typeof parsed.fontSize === 'number' ? Math.max(13, Math.min(26, parsed.fontSize)) : DEFAULT_BIONIC_PREFS.fontSize,
          preset: parsed.preset === 'off' ? 'off' : DEFAULT_BIONIC_PREFS.preset,
        };
        localStorage.setItem('lede.bionicPrefs', JSON.stringify(migrated));
        return migrated;
      }
      return { ...DEFAULT_BIONIC_PREFS, ...parsed, fontFamily: resolveReadingFont(parsed.fontFamily).id };
    }
  } catch {
    // ignore malformed local preference
  }
  return DEFAULT_BIONIC_PREFS;
}

export function ReaderPage({
  paperId,
  isActive = true,
  initialBlockId,
  initialVocabId,
  initialPanel = null,
  initialPdfOpen = false,
  navSeq = 0,
  theme,
  onThemeChange,
  onBack,
  onOpenVocab,
  onOpenSettings,
  onTitleLoaded,
  onPaperDeleted,
  showLlmGuide = false,
}: ReaderPageProps) {
  const { t, lang } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const [pageWidth, setPageWidth] = useState({ percent: 76, min: 50 });
  const blockRefs = useRef<Map<string, HTMLElement>>(new Map());
  const blockTextMap = useRef<Map<string, string>>(new Map());
  const restoredScrollRef = useRef(false);
  const progressBar = useRef<HTMLDivElement | null>(null);
  const nearbyBlocks = useRef(new Set<string>());
  const loadSeq = useRef(0);
  const titleCallback = useRef(onTitleLoaded);
  const reportedTitle = useRef('');
  titleCallback.current = onTitleLoaded;
  const previewPage = useRef<number | null>(null);
  const lastNavigation = useRef(navSeq);
  const pdfSyncTimerRef = useRef<number | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const didDragRef = useRef(false);

  const [paper, setPaper] = useState<Paper | null>(null);
  const [content, setContent] = useState<PaperContent | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [pinned, setPinned] = useState<PinnedTranslation[]>([]);
  const [vocab, setVocab] = useState<VocabEntry[]>([]);
  const annotationsRef = useRef({ highlights, vocab });
  annotationsRef.current = { highlights, vocab };
  const draft = useNoteDraft('paper.' + paperId, paper?.note_md, (value) =>
    api.updatePaper(paperId, { note_md: value }),
  );
  const { value: noteMd, change: handleNoteChange } = draft;
  const unsavedNote = draft.status !== 'saved' && draft.status !== 'saving';
  const position = useMemo(() => readingPosition(paperId, () => {
    setPaper((p) => p?.reading_status === 'unread' ? { ...p, reading_status: 'reading' } : p);
  }), [paperId]);
  const [preview, setPreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [prefs, setPrefs] = useState<BionicPrefs>(() => {
    const loaded = loadBionicPrefs();
    return { ...loaded, fontFamily: resolveReadingFont(loaded.fontFamily).id };
  });
  const prefsRef = useRef(prefs);
  const restoreZoom = useRef<(() => void) | undefined>(undefined);
  const [peeking, setPeeking] = useState(false);
  const [isSelecting, setIsSelecting] = useState(false);
  const [wantToc, setTocOpen] = useState(() => localStorage.getItem('lede.tocOpen') !== 'false');
  const [tocWidth, setTocWidth] = useState(() => {
    const n = Number(localStorage.getItem('lede.tocW'));
    return n >= 180 && n <= 320 ? n : 228;
  });
  const [wantPdf, setPdfOpen] = useState(() => Boolean(initialPdfOpen));
  const [pdfWidth, setPdfWidth] = useState(() => {
    const n = Number(localStorage.getItem('lede.pdfW'));
    return n >= 320 && n <= 680 ? n : 460;
  });
  const [wantNotes, setNotesOpen] = useState(() =>
    initialPanel ? true : localStorage.getItem('lede.notesOpen') === 'true',
  );
  const [notesWidth, setNotesWidth] = useState(() => {
    const n = Number(localStorage.getItem('lede.notesW'));
    return n >= 280 && n <= 680 ? n : 360;
  });
  const [notesTab, setNotesTab] = useState<NotesSidebarTab>(() => initialPanel ?? 'card');
  const [focusMode, setFocusMode] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [lastPanel, setLastPanel] = useState<Panel | null>(null);
  const layout = readerLayout(viewportWidth, {
    toc: wantToc && !focusMode ? tocWidth : 0,
    pdf: wantPdf && !focusMode ? pdfWidth : 0,
    notes: wantNotes && !focusMode ? notesWidth : 0,
  }, lastPanel);
  const tocOpen = layout.toc > 0;
  const pdfOpen = layout.pdf > 0;
  const notesOpen = layout.notes > 0;

  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  const rememberLine = useCallback((wheel?: WheelEvent) => {
    const area = scrollRef.current;
    if (area && area.scrollTop > 2) restoreZoom.current = zoomAnchor(area, READING_ANCHOR, wheel);
  }, []);

  const changePanel = useCallback((panel: Panel, open: boolean, persist = false) => {
    rememberLine();
    setFocusMode(false);
    setLastPanel((prev) => open ? panel : prev === panel ? null : prev);
    if (panel === 'toc') setTocOpen(open);
    if (panel === 'notes') setNotesOpen(open);
    if (panel === 'pdf') setPdfOpen(open);
    if (persist && panel !== 'pdf') localStorage.setItem('lede.' + panel + 'Open', String(open));
  }, [rememberLine]);
  const [zoomOsd, setZoomOsd] = useState('');
  const [zoomHint, setZoomHint] = useState('');
  const zoomOsdTimerRef = useRef<number | null>(null);
  const [readerGuideOpen, setReaderGuideOpen] = useState(
    () => localStorage.getItem('lede.readerGuideDismissed') !== 'true',
  );
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [lightboxPan, setLightboxPan] = useState({ x: 0, y: 0 });
  const lightboxDragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  useEffect(() => {
    if (initialPanel) {
      changePanel('notes', true);
      setNotesTab(initialPanel);
    }
  }, [paperId, initialPanel, navSeq, changePanel]);

  useEffect(() => {
    if (initialPdfOpen) {
      changePanel('pdf', true);
    }
  }, [paperId, initialPdfOpen, navSeq, changePanel]);

  const [activeBlockId, setActiveBlockId] = useState('');
  const [activePageIdx, setActivePageIdx] = useState(0);
  const pageLanding = useRef<{ id: string; top: number } | null>(null);
  const [syncedPdf, setSyncedPdf] = useState<{
    pageIdx: number;
    bbox: [number, number, number, number] | null;
    seq: number;
  }>({
    pageIdx: 0,
    bbox: null,
    seq: 0,
  });
  const pushPdfSync = useCallback((pageIdx: number, bbox: [number, number, number, number] | null) => {
    if (pdfSyncTimerRef.current) window.clearTimeout(pdfSyncTimerRef.current);
    setSyncedPdf((prev) => ({ pageIdx, bbox, seq: prev.seq + 1 }));
  }, []);
  const [flashedBlockId, setFlashedBlockId] = useState('');
  const [affiliations, setAffiliations] = useState(false);
  const [refsExpanded, setRefsExpanded] = useState(false);
  const [returnBlockId, setReturnBlockId] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  // Floating reader overlays
  const [wordState, setWordState] = useState<{
    info: ClickedWordInfo;
    saving?: boolean;
    saveError?: string;
    loading: boolean;
    result: WordTranslationResult | null;
    error: string;
    errorCode: string;
  } | null>(null);
  const [footnote, setFootnote] = useState<FootnoteInfo | null>(null);
  const [savingSelection, setSavingSelection] = useState(false);
  const [selAnchor, setSelAnchor] = useState<SelectionAnchor | null>(null);
  const [commentComposer, setCommentComposer] = useState<{
    anchor: SelectionAnchor;
    color: HighlightColor;
    style: Highlight['style'];
    text: string;
  } | null>(null);
  const [sentenceState, setSentenceState] = useState<{
    blockId: string;
    startOffset: number;
    endOffset: number;
    sourceText: string;
    sentence: string;
    rect: DOMRect;
    loading: boolean;
    result: SelectionTranslationResult | null;
    error: string;
    errorCode: string;
    isPinned: boolean;
  } | null>(null);
  const [citationState, setCitationState] = useState<{
    info: ClickedCitationInfo;
    entries: ReferenceItem[];
    locked: boolean;
  } | null>(null);
  const [activeHl, setActiveHl] = useState<{
    id: string;
    rect: DOMRect;
    editing: boolean;
    draft: string;
  } | null>(null);

  const [lightbox, setLightbox] = useState<{ url: string; caption: string } | null>(null);
  const [metaDrawerOpen, setMetaDrawerOpen] = useState(false);
  const [extractedModal, setExtractedModal] = useState<{ open: boolean; text: string }>({ open: false, text: '' });

  // A hidden tab stays mounted. Read the latest settings when it becomes visible
  // so an old tab never overwrites another paper's typography on the next wheel event.
  const applyPrefs = useCallback((next: BionicPrefs, wheel?: WheelEvent) => {
    if (JSON.stringify(next) === JSON.stringify(prefsRef.current)) return;
    rememberLine(wheel);
    prefsRef.current = next;
    setPrefs(next);
  }, [rememberLine]);

  useLayoutEffect(() => {
    if (!isActive) return;
    const sync = () => {
      applyPrefs(loadBionicPrefs());
      setReaderGuideOpen(localStorage.getItem('lede.readerGuideDismissed') !== 'true');
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'lede.bionicPrefs' || e.key === 'lede.readerGuideDismissed') sync();
    };
    sync();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [isActive, applyPrefs]);

  useLayoutEffect(() => {
    restoreZoom.current?.();
    restoreZoom.current = undefined;
  }, [prefs, layout.toc, layout.notes, layout.pdf, focusMode]);

  const updatePrefs = useCallback((next: BionicPrefs, wheel?: WheelEvent) => {
    applyPrefs(next, wheel);
    localStorage.setItem('lede.bionicPrefs', JSON.stringify(next));
  }, [applyPrefs]);

  const showZoomOsd = useCallback((label: string, hint = '') => {
    const stage = scrollRef.current;
    if (stage) {
      const { left, width } = stage.getBoundingClientRect();
      stage.style.setProperty('--notice-left', `${left + width / 2}px`);
    }
    setZoomOsd(label);
    setZoomHint(hint);
    if (zoomOsdTimerRef.current) window.clearTimeout(zoomOsdTimerRef.current);
    zoomOsdTimerRef.current = window.setTimeout(() => setZoomOsd(''), 1200);
  }, []);

  const resizeText = useCallback((step: number, wheel?: WheelEvent) => {
    const current = prefsRef.current;
    const fontSize = step ? readerSize(current.fontSize + step) : DEFAULT_BIONIC_PREFS.fontSize;
    if (fontSize !== current.fontSize) updatePrefs({ ...current, fontSize }, wheel);
    showZoomOsd(`${t.reader.fontSize} ${fontSize} px`, t.reader.zoomOsdReset);
  }, [showZoomOsd, t.reader.fontSize, t.reader.zoomOsdReset, updatePrefs]);

  // Observe the actual sheet: in automatic single-column mode its width
  // depends on the chosen font's ch, including late local font loads.
  useLayoutEffect(() => {
    const area = scrollRef.current;
    const page = sheetRef.current;
    if (!isActive || !area || !page) return;
    const measure = () => {
      if (!area.clientWidth) return;
      const percent = Math.round(100 * page.offsetWidth / area.clientWidth);
      const min = minWidthPercent(area.clientWidth, prefs.columns);
      setPageWidth(prev => prev.percent === percent && prev.min === min ? prev : { percent, min });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(page);
    return () => observer.disconnect();
  }, [isActive, preview, loading, content, prefs.columns]);

  const resizePaper = useCallback((step: number, wheel?: WheelEvent) => {
    const area = scrollRef.current;
    const page = sheetRef.current;
    if (!area?.clientWidth || !page) return;
    const current = prefsRef.current;
    const min = minWidthPercent(area.clientWidth, current.columns);
    const visible = Math.round(100 * page.offsetWidth / area.clientWidth);
    const next = Math.min(MAX_WIDTH, Math.max(min, visible + step * WIDTH_STEP));
    if (!step || next !== visible) updatePrefs(setWidthPreference(current, step ? next : undefined), wheel);
    showZoomOsd(step ? t.reader.pageWidth + ' ' + next + '%' : t.reader.widthRestored,
      step ? t.reader.widthReset : '');
  }, [showZoomOsd, t.reader.pageWidth, t.reader.widthRestored, t.reader.widthReset, updatePrefs]);

  const figureRef = useRef<HTMLDivElement>(null);
  const figureVisible = Boolean(lightbox);
  useLayoutEffect(() => {
    const el = figureRef.current;
    if (!el || !figureVisible || !isActive) return;
    const step = wheelSteps();
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = step(event);
      if (delta) setLightboxZoom(z => Math.max(0.75, Math.min(3.5, Math.round((z + delta * 0.2) * 100) / 100)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [figureVisible, isActive]);

  useEffect(() => {
    if (lightboxZoom <= 1) setLightboxPan({ x: 0, y: 0 });
  }, [lightboxZoom]);

  const openLightbox = useCallback((url: string, caption: string) => {
    setLightboxZoom(1);
    setLightboxPan({ x: 0, y: 0 });
    setLightbox({ url, caption });
  }, []);

  const toggleFocusMode = useCallback(() => {
    rememberLine();
    // A keyboard shortcut after closing a popover can leave a focus-visible
    // toolbar button behind. Return focus to the text so the bar can hide.
    scrollRef.current?.focus({ preventScroll: true });
    setFocusMode((prev) => !prev);
  }, [rememberLine]);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2400);
  };

  const [figureState, setFigureState] = useState<{
    info: ClickedFigureInfo;
    block: PaperBlock;
    locked: boolean;
  } | null>(null);
  // Switching to comparison can load new fonts and reflow the article several
  // times. Resume automatic PDF following on the reader's next navigation.
  const showingFigureSource = useRef(false);
  useEffect(() => {
    if (!pdfOpen || !isActive) return;
    const resume = () => { showingFigureSource.current = false; };
    const events = ['wheel', 'pointerdown', 'keydown'] as const;
    for (const event of events) document.addEventListener(event, resume, { capture: true, passive: true });
    return () => {
      for (const event of events) document.removeEventListener(event, resume, true);
      resume();
    };
  }, [pdfOpen, isActive]);
  useEffect(() => {
    if (!isActive || !figureState || figureState.locked) return;
    const area = scrollRef.current;
    const rect = figureState.info.rect;
    const close = () => setFigureState(null);
    let timer = 0;
    const leave = (e: MouseEvent) => {
      const overLabel = e.clientX >= rect.left && e.clientX <= rect.right &&
        e.clientY >= rect.top && e.clientY <= rect.bottom;
      if (overLabel || (e.target instanceof Element && e.target.closest('[data-figure-preview]'))) {
        window.clearTimeout(timer);
        timer = 0;
      } else if (!timer) {
        // Leave time to cross the gap to a short preview positioned above the label.
        timer = window.setTimeout(close, 130);
      }
    };
    document.addEventListener('mousemove', leave);
    area?.addEventListener('scroll', close);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousemove', leave);
      area?.removeEventListener('scroll', close);
    };
  }, [figureState, isActive]);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findIndex, setFindIndex] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [oneLinerDraft, setOneLinerDraft] = useState('');
  const [oneLinerSaving, setOneLinerSaving] = useState(false);

  const dismissFloating = useCallback(() => {
    setFootnote(null);
    setWordState(null);
    setSelAnchor(null);
    setCommentComposer(null);
    setSentenceState(null);
    setCitationState(null);
    setFigureState(null);
    setActiveHl(null);
  }, []);

  const floatingOpen = Boolean(footnote || wordState || selAnchor || commentComposer || sentenceState || citationState || figureState || activeHl);

  const readingTarget = wordState?.info ?? sentenceState ?? footnote;
  const reference = (figureState?.locked && figureState.info) || (citationState?.locked && citationState.info);
  const sourceId = readingTarget?.blockId ?? (reference ? reference.sourceBlockId : '');
  const sourceOffset = readingTarget?.startOffset ?? (reference ? reference.startOffset : 0);
  const sourceForJump = useRef<{ id: string; offset: number } | null>(null);
  const recall = useCallback((id: string, offset: number) => {
    const block = blockRefs.current.get(id);
    const stage = scrollRef.current;
    if (block && stage) recallSentence(block, blockTextMap.current.get(id) ?? '', offset, stage);
  }, []);
  const backToSentence = useCallback(() => {
    dismissFloating();
    if (sourceId) recall(sourceId, sourceOffset);
  }, [dismissFloating, recall, sourceId, sourceOffset]);

  // Passive hover previews must not displace a lookup the reader deliberately opened.
  const holdPreview = useRef(false);
  holdPreview.current = Boolean(sourceId || selAnchor || commentComposer || activeHl);
  const handleFootnote = useCallback((info: FootnoteInfo) => {
    dismissFloating();
    setFootnote(info);
  }, [dismissFloating]);

  useEffect(() => {
    if (!isActive) dismissFloating();
  }, [isActive, dismissFloating]);

  const wasDragged = useCallback(() => didDragRef.current, []);

  // Keep per-word hover suppressed whenever the user holds a non-collapsed text selection.
  useEffect(() => {
    if (!isActive || preview) return;
    const onSelectionChange = () => {
      const sel = window.getSelection();
      const hasSel = Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
      setIsSelecting((prev) => (pointerDownPosRef.current && didDragRef.current ? true : hasSel ? true : prev && hasSel));
    };
    const onWindowPointerUp = () => {
      pointerDownPosRef.current = null;
      window.setTimeout(() => {
        const sel = window.getSelection();
        const hasSel = Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
        setIsSelecting(hasSel);
        didDragRef.current = false;
      }, 30);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    window.addEventListener('pointerup', onWindowPointerUp);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('pointerup', onWindowPointerUp);
    };
  }, [isActive, preview]);

  const loadPaper = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoadError('');
    try {
      const p = await api.getPaper(paperId);
      if (loadSeq.current !== seq) return;
      setPaper(p);
      setOneLinerDraft(p.one_liner || '');
      if (reportedTitle.current !== p.title) {
        reportedTitle.current = p.title;
        titleCallback.current?.(p.title);
      }
      if (p.parse_status !== 'ready') {
        setPreview(true);
        setPdfOpen(false);
        setContent(null);
        setLoading(false);
        return;
      }
      const [c, ann] = await Promise.all([api.getPaperContent(paperId), api.getAnnotations(paperId)]);
      if (loadSeq.current !== seq) return;
      setContent(c);
      setHighlights(ann.highlights);
      setPinned(ann.pinned_translations);
      setVocab(ann.vocab);
      const txtMap = new Map<string, string>();
      for (const blk of c.blocks) {
        if (blk.type === 'asset' && blk.caption) txtMap.set(blk.id, blk.caption);
        else if (blk.text) txtMap.set(blk.id, blk.text);
      }
      blockTextMap.current = txtMap;
      if (c.blocks.length > 0) {
        setActiveBlockId(c.blocks[0].id);
        setActivePageIdx(c.blocks[0].page_idx);
        pushPdfSync(c.blocks[0].page_idx, c.blocks[0].bbox);
      }
      setLoading(false);
    } catch (err) {
      if (loadSeq.current !== seq) return;
      setLoadError(err instanceof Error ? err.message : 'Failed to load paper');
      setLoading(false);
    }
  }, [paperId, pushPdfSync]);

  useEffect(() => {
    restoredScrollRef.current = false;
    dismissFloating();
    void loadPaper();
    return () => { loadSeq.current++; };
  }, [loadPaper, dismissFloating]);

  // Keep scroll position, selection and open tabs when another device edits this paper.
  useEffect(() => {
    let stopped = false;
    const refresh = async () => {
      const [updated, annotations] = await Promise.all([api.getPaper(paperId), api.getAnnotations(paperId)]);
      if (stopped) return;
      draft.acceptRemote(updated.note_md);
      setPaper(updated);
      setHighlights(annotations.highlights);
      setVocab(annotations.vocab);
    };
    const apply = () => { void refresh().catch(() => {}); };
    window.addEventListener('lede-sync-applied', apply);
    return () => { stopped = true; window.removeEventListener('lede-sync-applied', apply); };
  }, [paperId, draft.acceptRemote]);

  // A ready library row or a search result can target an existing PDF preview.
  // Only explicit navigation switches modes, not a background completion.
  useEffect(() => {
    if (lastNavigation.current === navSeq) return;
    lastNavigation.current = navSeq;
    if (!preview) return;
    if (content && paper?.parse_status === 'ready') setPreview(false);
    else void loadPaper();
  }, [navSeq, preview, content, paper?.parse_status, loadPaper]);

  // A preview stays mounted while parsing. Poll only metadata, once at a time.
  useEffect(() => {
    if (!paper || loadError || paper.parse_status === 'failed') return;
    if (paper.parse_status === 'ready' && !paper.metadata_pending) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (paper.parse_status !== 'ready') {
        await loadPaper();
        return;
      }
      try {
        const updated = await api.getPaper(paperId);
        if (cancelled) return;
        setPaper(updated);
        if (updated.title !== paper.title) titleCallback.current?.(updated.title);
      } catch {
        // A failed metadata refresh must not dismiss the existing reader.
      }
    }, 1250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [paper, loadError, paperId, loadPaper]);

  useEffect(() => {
    if (metaDrawerOpen) void api.listCollections().then(({ items }) => setCollections(items)).catch(() => {});
  }, [metaDrawerOpen]);

  // Vocabulary may be edited in another workspace tab.
  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    if (content) {
      void api.getAnnotations(paperId).then((data) => {
        if (!cancelled) setVocab(data.vocab);
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [isActive, paperId]);

  const jumpToBlock = useCallback(
    (blockId: string, recordReturnFrom?: string, instant = false, resumeRatio?: number, vocabId?: string) => {
      if (recordReturnFrom) setReturnBlockId(recordReturnFrom);
      const target = content?.blocks.find((b) => b.id === blockId);
      if (target?.section === 'references') setRefsExpanded(true);
      const performScroll = (attemptsLeft: number) => {
        const container = scrollRef.current;
        const el = blockRefs.current.get(blockId);
        if (container && el) {
          const cRect = container.getBoundingClientRect();
          const entry = vocabId && annotationsRef.current.vocab.find(v => v.id === vocabId);
          // A phrase can contain other saved words. Locate by offsets, not by the
          // single decoration that won at each overlap.
          const destinations = new Set<HTMLElement>();
          if (entry) {
            for (const part of el.querySelectorAll<HTMLElement>('[data-os][data-oe]')) {
              if (Number(part.dataset.os) < entry.end_offset && Number(part.dataset.oe) > entry.start_offset) {
                const word = part.closest<HTMLElement>('.lede-word');
                if (word) destinations.add(word);
              }
            }
          }
          const word = destinations.values().next().value;
          const line = resumeRatio === undefined ? undefined : position.line(blockId, resumeRatio);
          const token = line && el.querySelector<HTMLElement>('[data-os="' + line.offset + '"]');
          const eRect = (word || token || el).getBoundingClientRect();
          // Use the same probe as the scroll handler when resuming, so repeated
          // close/reopen cycles do not drift back a paragraph each time.
          const resumeOffset = resumeRatio === undefined ? undefined :
            line && token ? line.top : position.blockTop(blockId, resumeRatio, eRect.height);
          const offset = resumeOffset ?? (word ? cRect.height * 0.4 : instant ? 138 : target?.type === 'heading' ? 132 : cRect.height * 0.28);
          const nextTop = Math.max(0, container.scrollTop + eRect.top - cRect.top - offset);
          container.scrollTo({ top: nextTop, behavior: instant || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
          if (word) {
            destinations.forEach(item => item.classList.add('lede-word-destination'));
            window.setTimeout(() => destinations.forEach(item => item.classList.remove('lede-word-destination')), 2200);
          } else if (resumeOffset === undefined) {
            setFlashedBlockId('');
            window.requestAnimationFrame(() => setFlashedBlockId(blockId));
            window.setTimeout(() => setFlashedBlockId((cur) => (cur === blockId ? '' : cur)), 1500);
          }
          if (target) {
            setActiveBlockId(target.id);
            setActivePageIdx(target.page_idx);
            pushPdfSync(target.page_idx, target.bbox);
          }
        } else if (attemptsLeft > 0) {
          window.requestAnimationFrame(() => performScroll(attemptsLeft - 1));
        }
      };
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => performScroll(10)));
    },
    [content, position],
  );

  useEffect(() => {
    if (initialBlockId) restoredScrollRef.current = false;
  }, [initialBlockId, navSeq]);

  // Restore scroll location (explicit query block takes priority over saved reading position).
  useEffect(() => {
    if (!isActive || preview || loading || !content || restoredScrollRef.current) return;
    restoredScrollRef.current = true;
    const pending = position.restore();
    const page = previewPage.current;
    previewPage.current = null;
    const ratio = pending?.scroll_ratio ?? paper?.scroll_ratio ?? 0;
    const targetId = initialBlockId || (page !== null && page > 0
      ? content.blocks.find((b) => b.page_idx >= page)?.id
      : ratio > 0.02 ? (pending?.last_block_id || paper?.last_block_id) : undefined);
    if (targetId && content.blocks.some((b) => b.id === targetId)) {
      jumpToBlock(targetId, undefined, true, initialBlockId || page !== null ? undefined : ratio, initialVocabId);
    } else if (ratio > 0.02 && scrollRef.current) {
      const el = scrollRef.current;
      el.scrollTop = (el.scrollHeight - el.clientHeight) * ratio;
    } else if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [isActive, preview, loading, content, initialBlockId, initialVocabId, navSeq, paper?.last_block_id, paper?.scroll_ratio, jumpToBlock, position]);

  // Keyboard shortcuts: B toggles bionic mode; hold Space peeks original text; Esc dismisses overlays.
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActive || preview || document.querySelector('dialog[open]') || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
        window.requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.key === '0')) {
        if (!isTypingTarget(e.target)) {
          e.preventDefault();
          resizeText(e.key === '0' ? 0 : e.key === '-' ? -1 : 1);
          return;
        }
      }
      if (e.key === 'Escape') {
        if (document.querySelector('[popover]:is(:popover-open, .\\:popover-open)')) {
          if (focusMode) window.requestAnimationFrame(() => scrollRef.current?.focus({ preventScroll: true }));
          return;
        }
        if (figureVisible) {
          setLightbox(null);
          return;
        }
        if (floatingOpen) return backToSentence();
        if (findOpen) {
          setFindOpen(false);
          setFindQuery('');
          return;
        }
        if (layout.overlay && lastPanel) return changePanel(lastPanel, false);
        if (focusMode) toggleFocusMode();
        return;
      }
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const keyLow = e.key.toLowerCase();
      if ((e.key === '?' || e.key === '？' || (e.code === 'Slash' && e.shiftKey)) && !e.repeat) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }
      if (keyLow === 'b' && !e.repeat) {
        e.preventDefault();
        const prev = prefsRef.current;
        updatePrefs({ ...prev, preset: prev.preset === 'off' ? prev.lastActivePreset : 'off' });
      } else if ((e.key === '[' || e.key === ']') && !e.repeat) {
        e.preventDefault();
        const prev = prefsRef.current;
        const idx = PRESET_ORDER.indexOf(prev.preset);
        const preset = PRESET_ORDER[Math.max(0, Math.min(PRESET_ORDER.length - 1, idx + (e.key === ']' ? 1 : -1)))];
        updatePrefs(preset === 'off' ? { ...prev, preset } : {
          ...prev, preset, lastActivePreset: preset,
          ratio: PRESET_RATIOS[preset].ratio, tailOpacity: PRESET_RATIOS[preset].tailOpacity,
        });
      } else if (keyLow === 'f' && !e.repeat) {
        e.preventDefault();
        toggleFocusMode();
      } else if (keyLow === 't' && !e.repeat) {
        e.preventDefault();
        changePanel('toc', !tocOpen, true);
      } else if (keyLow === 'p' && !e.repeat) {
        e.preventDefault();
        changePanel('pdf', !pdfOpen);
      } else if (keyLow === 'n' && !e.repeat) {
        e.preventDefault();
        changePanel('notes', !notesOpen, true);
      } else if (keyLow === 'c' && !e.repeat) {
        e.preventDefault();
        if (notesOpen && notesTab === 'card') {
          changePanel('notes', false, true);
        } else {
          setNotesTab('card');
          changePanel('notes', true, true);
        }
      } else if (e.code === 'Space' && !e.repeat && !(e.target instanceof Element && e.target.closest('button, a'))) {
        e.preventDefault();
        setPeeking(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!isActive) return;
      if (e.code === 'Space') setPeeking(false);
    };
    const releasePeek = () => setPeeking(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releasePeek);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releasePeek);
    };
  }, [backToSentence, findOpen, isActive, preview, resizeText, updatePrefs, toggleFocusMode, changePanel, tocOpen, pdfOpen, notesOpen, notesTab, layout.overlay, lastPanel, focusMode, figureVisible, floatingOpen]);

  // Listen on the active reader, including its toolbar and margins. The PDF
  // and the enlarged figure each own a separate, non-passive wheel listener.
  useLayoutEffect(() => {
    const root = scrollRef.current?.closest<HTMLElement>('.lede-reader-shell');
    if (!root || !isActive || preview) return;
    const step = wheelSteps();
    let gesture = marginGesture();
    const isMargin = (e: MouseEvent) => {
      if (!sheetRef.current || e.target !== scrollRef.current) return false;
      const rect = sheetRef.current.getBoundingClientRect();
      return e.clientX < rect.left || e.clientX > rect.right;
    };
    const reset = (e: MouseEvent) => {
      if (prefsRef.current.marginWheel !== false && isMargin(e)) resizePaper(0);
    };
    const firstHint = (e: PointerEvent) => {
      if (e.buttons || e.pointerType !== 'mouse' || prefsRef.current.marginWheel === false || !isMargin(e)) return;
      showZoomOsd(t.reader.marginHint, t.reader.widthReset);
      localStorage.setItem('lede.widthHintSeen', '1');
      root.removeEventListener('pointerover', firstHint);
    };
    const onWheel = (e: WheelEvent) => {
      if (e.altKey || !e.deltaY || !(e.target instanceof Element)) return;
      if (e.target.closest('.lede-reader-pdf, .lede-lightbox, dialog')) return;
      if (!e.ctrlKey && !e.metaKey) {
        if (e.shiftKey || prefsRef.current.marginWheel === false || !scrollRef.current?.contains(e.target)) return;
        const delta = gesture(e, isMargin(e));
        if (delta === null) return;
        e.preventDefault();
        if (delta) resizePaper(delta, e);
        return;
      }
      gesture = marginGesture();
      e.preventDefault();
      const delta = step(e);
      if (delta) resizeText(delta, e);
    };
    root.addEventListener('wheel', onWheel, { capture: true, passive: false });
    root.addEventListener('dblclick', reset);
    if (!localStorage.getItem('lede.widthHintSeen')) root.addEventListener('pointerover', firstHint);
    return () => {
      root.removeEventListener('wheel', onWheel, true);
      root.removeEventListener('dblclick', reset);
      root.removeEventListener('pointerover', firstHint);
    };
  }, [isActive, preview, resizeText, resizePaper, showZoomOsd, t.reader.marginHint, t.reader.widthReset]);

  const blockIndex = useMemo(() => new Map((content?.blocks ?? []).map((b) => [b.id, b])), [content]);
  const blockSetters = useMemo(() => new Map((content?.blocks ?? []).map(({ id }) => [
    id,
    (el: HTMLElement | null) => {
      if (el) blockRefs.current.set(id, el);
      else blockRefs.current.delete(id);
    },
  ])), [content]);

  // Restrict layout reads to nearby paragraphs. A large jump may arrive
  // before the next observer notification, so keep a one-off fallback.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !content || !isActive || preview || typeof IntersectionObserver === 'undefined') return;
    const nearby = nearbyBlocks.current;
    const ids = new Map<Element, string>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = ids.get(entry.target);
        if (!id) continue;
        if (entry.isIntersecting) nearby.add(id);
        else nearby.delete(id);
      }
    }, { root, rootMargin: '500px 0px' });
    for (const [id, el] of blockRefs.current) {
      ids.set(el, id);
      observer.observe(el);
    }
    return () => { observer.disconnect(); nearby.clear(); };
  }, [isActive, content, refsExpanded, preview]);

  const handleCanvasScroll = () => {
    const container = scrollRef.current;
    if (!isActive || !container || !content || content.blocks.length === 0) return;
    const containerTop = container.getBoundingClientRect().top;
    const probeY = containerTop + 140;

    let bestBlock = content.blocks[0];
    let bestDist = Number.POSITIVE_INFINITY;
    const measure = (blk: PaperBlock | undefined) => {
      if (!blk) return;
      const el = blockRefs.current.get(blk.id);
      if (!el) return;
      // A paragraph spanning columns has a bounding box that includes
      // unrelated text. Only the individual fragments locate a real line.
      for (const r of el.getClientRects()) {
        const dist = Math.max(0, r.top - probeY, probeY - r.bottom);
        if (dist < bestDist) {
          bestDist = dist;
          bestBlock = blk;
        }
      }
    };
    // After a long outline jump the observer still reports the previous
    // viewport for one frame. The destination must participate immediately.
    if (requestedSection.current) measure(blockIndex.get(requestedSection.current));
    for (const id of nearbyBlocks.current) measure(blockIndex.get(id));
    // After a rapid page jump, the previous observer set can include a
    // fragmented paragraph beyond the probe. Hit-test the visible columns
    // before falling back to a full walk of a potentially long paper.
    if (bestDist > 20 && sheetRef.current) {
      const sheet = sheetRef.current.getBoundingClientRect();
      for (const fraction of [.27, .73, .5]) {
        const hit = document.elementsFromPoint(sheet.left + sheet.width * fraction, probeY)
          .find(el => sheetRef.current?.contains(el) && el.hasAttribute('data-block-id'));
        const id = hit?.getAttribute('data-block-id');
        if (id) measure(blockIndex.get(id));
        if (bestDist === 0) break;
      }
    }
    if (bestDist > container.clientHeight) {
      for (const blk of content.blocks) measure(blk);
    }
    // At the end of a paper the last page can be shorter than the viewport.
    // Keep a clicked destination until the user actually scrolls away.
    const landing = pageLanding.current;
    if (landing && Math.abs(container.scrollTop - landing.top) <= 1) {
      bestBlock = blockIndex.get(landing.id) ?? bestBlock;
    } else {
      pageLanding.current = null;
    }
    if (activeBlockId !== bestBlock.id) {
      setActiveBlockId(bestBlock.id);
      setActivePageIdx(bestBlock.page_idx);
      if (!pdfOpen && !showingFigureSource.current) pushPdfSync(bestBlock.page_idx, bestBlock.bbox);
    }

    if (pdfOpen && !showingFigureSource.current) {
      if (pdfSyncTimerRef.current) window.clearTimeout(pdfSyncTimerRef.current);
      pdfSyncTimerRef.current = window.setTimeout(() => {
        pushPdfSync(bestBlock.page_idx, bestBlock.bbox);
      }, 150);
    }

    const maxScroll = Math.max(1, container.scrollHeight - container.clientHeight);
    // Short final sections may never reach the reading probe. Keep the actual
    // reading position independent of the section highlighted in the outline.
    if (maxScroll - container.scrollTop <= 1) {
      const chosen = blockRefs.current.get(requestedSection.current);
      setTailSection(chosen && chosen.getBoundingClientRect().top >= probeY - 10
        ? requestedSection.current : content.toc.at(-1)?.block_id ?? '');
      requestedSection.current = '';
    } else {
      if (bestBlock.id === requestedSection.current && bestDist === 0) requestedSection.current = '';
      if (tailSection) setTailSection('');
    }
    const ratio = Math.max(0, Math.min(1, container.scrollTop / maxScroll));
    if (progressBar.current) progressBar.current.style.transform = `scaleX(${ratio})`;
    const rect = blockRefs.current.get(bestBlock.id)?.getBoundingClientRect();
    position.change(container.scrollTop < 2 ? '' : bestBlock.id, ratio,
      rect && { top: rect.top - containerTop, height: rect.height }, () => {
        const block = blockRefs.current.get(bestBlock.id);
        const text = blockTextMap.current.get(bestBlock.id) ?? '';
        const box = container.getBoundingClientRect();
        const section = blockIndex.get(tocByBlock.get(bestBlock.id) ?? '')?.text ?? '';
        const line = block && box.width ? visibleLine(block, box.top + 140) : undefined;
        const offset = line ? Number(line.dataset.os) : undefined;
        const words = text && text !== section
          ? findSentenceAtOffset(text, offset ?? 0, new Set(bestBlock.raised_offsets)).cleanText : '';
        const excerpt = ['p. ' + (bestBlock.page_idx + 1), section.slice(0, 64), words.slice(0, 220)].filter(Boolean).join('  ·  ');
        return { offset, lineTop: line ? line.getBoundingClientRect().top - box.top : undefined, excerpt };
      });
  };

  useEffect(() => {
    if (!isActive) return;
    const flush = () => { void position.flush(); };
    const onVisibility = () => { if (document.hidden) flush(); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
      if (pdfSyncTimerRef.current) window.clearTimeout(pdfSyncTimerRef.current);
      if (zoomOsdTimerRef.current) window.clearTimeout(zoomOsdTimerRef.current);
      setZoomOsd('');
      setPeeking(false);
    };
  }, [position, isActive]);

  useEffect(() => {
    if (!notesOpen || !isActive || notesTab !== 'note') void draft.flush();
  }, [isActive, notesOpen, notesTab, draft.flush]);

  const exportMarkdown = async () => {
    if (!(await draft.flush())) {
      changePanel('notes', true);
      setNotesTab('note');
      showToast(lang === 'zh' ? '请先保存笔记再导出' : 'Save your note before exporting');
      return;
    }
    // Dispatch a real click after the last PATCH completes. App also handles
    // downloads through the native save dialog.
    const link = document.createElement('a');
    link.href = `/api/papers/${encodeURIComponent(paperId)}/export`;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleCopyBibtex = async () => {
    try {
      const res = await api.exportBibtex([paperId]);
      if (res.bibtex.trim()) {
        await navigator.clipboard.writeText(res.bibtex);
        showToast(lang === 'zh' ? '已复制 BibTeX 引用' : 'BibTeX citation copied');
      }
    } catch {
      showToast(lang === 'zh' ? '复制 BibTeX 失败' : 'Failed to copy BibTeX');
    }
  };

  const estimatedMinutes = useMemo(() => {
    const blocks = content?.blocks;
    if (!blocks || blocks.length === 0) return 0;
    let words = 0;
    for (const blk of blocks) {
      if (blk.section === 'references') continue;
      const text = blk.type === 'asset' ? blk.caption : blk.text;
      if (text) words += text.trim().split(/\s+/).filter(Boolean).length;
    }
    return words > 0 ? Math.max(1, Math.round(words / 220)) : 0;
  }, [content?.blocks]);

  const refMap = useMemo(() => {
    const m = new Map<string, ReferenceItem>();
    for (const r of content?.references ?? []) m.set(r.key, r);
    return m;
  }, [content]);

  const knownRefs = useMemo(() => new Set(refMap.keys()), [refMap]);

  const highlightsByBlock = useMemo(() => {
    const m = new Map<string, HighlightRange[]>();
    for (const h of highlights) {
      const list = m.get(h.block_id) ?? [];
      list.push({ id: h.id, start: h.start_offset, end: h.end_offset, color: h.color, style: h.style });
      m.set(h.block_id, list);
    }
    return m;
  }, [highlights]);

  const vocabByBlock = useMemo(() => {
    const m = new Map<string, VocabRange[]>();
    for (const v of vocab) {
      const list = m.get(v.block_id) ?? [];
      list.push({ id: v.id, start: v.start_offset, end: v.end_offset, meaning: v.meaning || v.note || v.term, known: v.mastery === 'known' });
      m.set(v.block_id, list);
    }
    // When a saved word is inside a phrase, keep the word clickable too.
    for (const list of m.values()) list.sort((a, b) => (a.end - a.start) - (b.end - b.start));
    return m;
  }, [vocab]);

  const pinnedByBlock = useMemo(() => {
    const m = new Map<string, PinnedTranslation[]>();
    for (const p of pinned) {
      const list = m.get(p.block_id) ?? [];
      list.push(p);
      m.set(p.block_id, list);
    }
    return m;
  }, [pinned]);

  // Keep the exact same spans for B and Space. Only their paint changes.
  const emphasisPreset = prefs.preset === 'off' ? prefs.lastActivePreset : prefs.preset;
  const fixationOpts = useMemo(
    () => ({
      preset: emphasisPreset,
      ratio: prefs.ratio,
      skipStopwords: prefs.skipStopwords,
      skipAcronyms: prefs.skipAcronyms,
    }),
    [emphasisPreset, prefs.ratio, prefs.skipStopwords, prefs.skipAcronyms],
  );

  const openSaved = useCallback((entry: VocabEntry, rect: DOMRect) => {
    setWordState({
      info: {
        word: entry.term, blockId: entry.block_id, startOffset: entry.start_offset,
        endOffset: entry.end_offset, sentence: entry.source_sentence, vocabId: entry.id, rect,
      },
      loading: false, error: '', errorCode: '',
      result: {
        word: entry.term, lemma: entry.lemma, phonetic: entry.phonetic, pos: entry.pos,
        meaning: entry.meaning, note: '', target_lang: '', cached: true, model: 'vocab',
      },
    });
  }, []);

  const handleWordClick = useCallback(
    async (info: ClickedWordInfo) => {
      setSelAnchor(null);
      setCommentComposer(null);
      setSentenceState(null);
      setCitationState(null);
      setActiveHl(null);

      // Instant zero-latency open for words already recorded in the paper's vocabulary.
      const existingSaved = info.vocabId ? annotationsRef.current.vocab.find((v) => v.id === info.vocabId) : undefined;
      if (existingSaved) return openSaved(existingSaved, info.rect);

      setWordState({ info, loading: true, result: null, error: '', errorCode: '' });
      try {
        const res = await api.translateWord({ paper_id: paperId, word: info.word, sentence: info.sentence });
        setWordState((cur) => (cur && cur.info === info ? { ...cur, loading: false, result: res } : cur));
      } catch (err) {
        const code = err instanceof ApiError ? err.code : 'ERROR';
        const message = err instanceof Error ? err.message : 'Translation failed';
        setWordState((cur) =>
          cur && cur.info === info ? { ...cur, loading: false, error: message, errorCode: code } : cur,
        );
      }
    },
    [paperId, openSaved],
  );

  const handleHighlightClick = useCallback(
    (info: ClickedHighlightInfo) => {
      const target = annotationsRef.current.highlights.find((h) => h.id === info.highlightId);
      if (!target) return;
      setWordState(null);
      setSelAnchor(null);
      setCommentComposer(null);
      setSentenceState(null);
      setCitationState(null);
      setActiveHl({ id: target.id, rect: info.rect, editing: false, draft: target.comment });
    },
    [],
  );

  const cyclePaperStatus = async () => {
    if (!paper) return;
    const upd = await api.updatePaper(paper.id, { reading_status: NEXT_STATUS[paper.reading_status] });
    setPaper(upd);
  };

  const runSelectionTranslate = useCallback(
    async (blockId: string, startOffset: number, endOffset: number, text: string, context: string, rect: DOMRect) => {
      setSelAnchor(null);
      setCommentComposer(null);
      setWordState(null);
      setCitationState(null);
      window.getSelection()?.removeAllRanges();
      setSentenceState({
        blockId,
        startOffset,
        endOffset,
        sourceText: text,
        sentence: context,
        rect,
        loading: true,
        result: null,
        error: '',
        errorCode: '',
        isPinned: false,
      });
      try {
        const res = await api.translateSelection({ paper_id: paperId, text, context });
        setSentenceState((cur) => (cur && cur.rect === rect ? { ...cur, loading: false, result: res } : cur));
      } catch (err) {
        const code = err instanceof ApiError ? err.code : 'ERROR';
        const message = err instanceof Error ? err.message : 'Translation failed';
        setSentenceState((cur) =>
          cur && cur.rect === rect ? { ...cur, loading: false, error: message, errorCode: code } : cur,
        );
      }
    },
    [paperId],
  );

  const handleSentenceShiftClick = useCallback(
    (info: ClickedSentenceInfo) => {
      runSelectionTranslate(info.blockId, info.startOffset, info.endOffset, info.text, info.text, info.rect);
    },
    [runSelectionTranslate],
  );

  const handleCitationInteract = useCallback(
    (info: ClickedCitationInfo, trigger: 'hover' | 'click') => {
      if (trigger === 'hover' && holdPreview.current) return;
      if (trigger === 'click') dismissFloating();
      else setFigureState(null);
      const entries = info.keys.map((k) => refMap.get(k)).filter((x): x is ReferenceItem => Boolean(x));
      if (entries.length === 0) return;
      setCitationState((cur) => {
        if (trigger === 'hover' && cur?.locked) return cur;
        return { info, entries, locked: trigger === 'click' };
      });
    },
    [refMap, dismissFloating],
  );

  const handleProseMouseUp = () => {
    window.requestAnimationFrame(() => {
      const { anchor, crossBlock } = captureSelectionAnchor((id) => blockTextMap.current.get(id));
      if (crossBlock) {
        showToast(t.reader.crossBlockHint);
        setSelAnchor(null);
        return;
      }
      if (anchor) {
        setWordState(null);
        setCitationState(null);
        setSelAnchor(anchor);
      }
    });
  };

  const updateMark = async (id: string, patch: Partial<Pick<Highlight, 'style' | 'color' | 'comment' | 'card_field'>>) => {
    try {
      const updated = await api.updateHighlight(id, patch);
      setHighlights(prev => prev.map(h => h.id === id ? updated : h));
      return true;
    } catch (err) {
      showToast(String(err));
      return false;
    }
  };

  const handleQuickHighlight = async (
    anchor: SelectionAnchor,
    color: HighlightColor,
    comment = '',
    style: Highlight['style'] = 'highlight',
    cardField: CardField = '',
  ) => {
    const created = await api.createHighlight(paperId, {
      block_id: anchor.blockId,
      start_offset: anchor.startOffset,
      end_offset: anchor.endOffset,
      quote: anchor.quote,
      color,
      style,
      comment,
      card_field: cardField,
    }).catch(err => { showToast(String(err)); return null; });
    if (!created) return;
    setHighlights((prev) => [...prev, created]);
    setSelAnchor(null);
    setCommentComposer(null);
    window.getSelection()?.removeAllRanges();
    if (cardField) {
      const label = cardFieldLabel(cardField as ActiveCardField, lang);
      showToast(lang === 'zh' ? `已归入科研卡片 · ${label}` : `Filed to Card · ${label}`);
      if (notesOpen) setNotesTab('card');
    } else if (comment.trim()) {
      changePanel('notes', true);
      setNotesTab('highlights');
    }
  };

  const pageByBlock = useMemo(() => {
    const map = new Map<string, number>();
    for (const blk of content?.blocks ?? []) map.set(blk.id, blk.page_idx);
    return map;
  }, [content]);

  const handleSaveCard = useCallback(
    async (patch: { one_liner?: string; card?: Partial<PaperCard> }) => {
      const updated = await api.updatePaper(paperId, patch);
      setPaper(updated);
    },
    [paperId],
  );

  const handleJumpToHighlight = useCallback(
    (hl: Highlight) => {
      if (layout.overlay) changePanel('notes', false);
      jumpToBlock(hl.block_id);
      window.setTimeout(() => {
        const el = scrollRef.current?.querySelector<HTMLElement>(`[data-block-id="${hl.block_id}"]`);
        const blk = content?.blocks.find((b) => b.id === hl.block_id);
        if (el && blk && scrollRef.current) {
          recallSentence(el, blk.text || blk.caption || '', hl.start_offset, scrollRef.current);
        }
      }, 60);
    },
    [layout.overlay, changePanel, jumpToBlock, content],
  );

  const handleSendCardToNote = useCallback(() => {
    if (!paper) return;
    const outline = cardToMarkdownOutline(
      normalizeCard(paper.card),
      paper.one_liner || '',
      highlights,
      pageByBlock,
      lang,
    );
    if (!outline) return;
    const nextNote = noteMd.trim() ? `${noteMd.trimEnd()}\n\n${outline}` : outline;
    handleNoteChange(nextNote);
    changePanel('notes', true, true);
    setNotesTab('note');
    showToast(lang === 'zh' ? '已将科研卡片汇总到笔记' : 'Research card copied to notes');
  }, [paper, highlights, pageByBlock, lang, noteMd, handleNoteChange, changePanel]);

  const saveSelection = async (info: ClickedWordInfo, meaning = '') => {
    if (savingSelection) return;
    const term = info.word.trim();
    if (term.length > 1800 || meaning.length > 1800) {
      showToast(lang === 'zh' ? '选段或译文过长，请选短一点的片段' : 'Select a shorter passage to save.');
      return;
    }
    setSavingSelection(true);
    try {
      const entry = await api.createVocab({
        paper_id: paperId, block_id: info.blockId, start_offset: info.startOffset, end_offset: info.endOffset,
        term, kind: /\s/.test(term) ? 'expression' : 'word',
        lemma: '', phonetic: '', pos: '', meaning,
        source_sentence: info.sentence.includes(term) && info.sentence.length <= 4000 ? info.sentence : term,
      });
      setVocab(prev => [...prev.filter(v => v.id !== entry.id), entry]);
      window.getSelection()?.removeAllRanges();
      dismissFloating();
      openSaved(entry, info.rect);
    } catch (err) {
      showToast(String(err));
    } finally {
      setSavingSelection(false);
    }
  };

  const handleSaveWord = async () => {
    if (!wordState?.result || wordState.saving) return;
    const { info, result } = wordState;
    setWordState({ ...wordState, saving: true, saveError: '' });
    try {
      const created = await api.createVocab({
        paper_id: paperId,
        block_id: info.blockId,
        start_offset: info.startOffset,
        end_offset: info.endOffset,
        kind: 'word',
        term: result.word || info.word,
        lemma: result.lemma || '',
        phonetic: result.phonetic || '',
        pos: result.pos || '',
        meaning: result.meaning,
        source_sentence: info.sentence,
      });
      setVocab(prev => [...prev.filter(v => v.id !== created.id), created]);
      setWordState(cur => cur?.info === info ? { ...cur, saving: false } : cur);
    } catch (err) {
      setWordState(cur => cur?.info === info ? { ...cur, saving: false, saveError: String(err) } : cur);
    }
  };

  const handlePinSentence = async () => {
    if (!sentenceState || !sentenceState.result || sentenceState.isPinned) return;
    const created = await api.createPinnedTranslation(paperId, {
      block_id: sentenceState.blockId,
      start_offset: sentenceState.startOffset,
      end_offset: sentenceState.endOffset,
      source_text: sentenceState.sourceText,
      translation: sentenceState.result.translation,
      note: sentenceState.result.note,
    });
    setPinned((prev) => [...prev, created]);
    setSentenceState((cur) => (cur ? { ...cur, isPinned: true } : null));
  };

  const openExtractedText = async () => {
    const res = await api.getExtractedText(paperId);
    setExtractedModal({ open: true, text: res.text });
  };

  const handleReparse = async () => {
    try {
      if (!preview && !(await draft.flush())) {
        changePanel('notes', true);
        setNotesTab('note');
        return;
      }
      const updated = await api.retryPaper(paperId);
      setLoadError('');
      setPaper(updated);
      setContent(null);
      setPreview(true);
      setPdfOpen(false);
      restoredScrollRef.current = false;
      dismissFloating();
    } catch (err) {
      const message = err instanceof Error ? err.message : t.library.parseFailed;
      if (preview) setLoadError(message);
      else showToast(message);
    }
  };

  const tocByBlock = useMemo(() => {
    const result = new Map<string, string>();
    if (!content || content.toc.length === 0) return result;
    let current = content.toc[0].block_id;
    const tocSet = new Set(content.toc.map((x) => x.block_id));
    for (const blk of content.blocks) {
      if (tocSet.has(blk.id)) current = blk.id;
      result.set(blk.id, current);
    }
    return result;
  }, [content]);
  const requestedSection = useRef('');
  const [tailSection, setTailSection] = useState('');
  const activeTocId = tailSection || tocByBlock.get(activeBlockId);

  const bodyBlocks = useMemo(
    () => (content?.blocks ?? []).filter((b) => b.section !== 'references'),
    [content],
  );
  const authorBlocks = useMemo(() => bylineIds(bodyBlocks), [bodyBlocks]);
  const bodyPages = useMemo(() => {
    const groups: Array<{ pageIdx: number; blocks: typeof bodyBlocks }> = [];
    const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
    const mastheadTitle = paper ? normTitle(paper.title) : '';
    for (const blk of bodyBlocks) {
      if (
        paper &&
        blk.type === 'title' &&
        blk.page_idx === 0 &&
        (() => {
          const bt = normTitle(blk.text);
          return bt === mastheadTitle || (bt.length >= 20 && (mastheadTitle.includes(bt) || bt.includes(mastheadTitle)));
        })()
      ) {
        continue;
      }
      const last = groups[groups.length - 1];
      if (!last || last.pageIdx !== blk.page_idx) {
        groups.push({ pageIdx: blk.page_idx, blocks: [blk] });
      } else {
        last.blocks.push(blk);
      }
    }
    return groups.map(group => ({ ...group, footnotes: pageFootnotes(group.blocks), superscripts: pageSuperscripts(group.blocks, authorBlocks) }));
  }, [bodyBlocks, paper?.title, authorBlocks]);
  const refBlocks = useMemo(
    () => (content?.blocks ?? []).filter((b) => b.section === 'references' && b.type === 'reference'),
    [content],
  );
  const refHeading = useMemo(
    () => content?.blocks.find(b => b.section === 'references' && b.type === 'heading'),
    [content],
  );

  const starts = useMemo(() => pageStarts(bodyPages.map(group => group.blocks[0]), refBlocks), [bodyPages, refBlocks]);
  const previousPage = starts.findLast(b => b.page_idx < activePageIdx);
  const nextPage = starts.find(b => b.page_idx > activePageIdx);
  const turnToPage = (target: PaperBlock) => {
    dismissFloating();
    if (target.section === 'references') setRefsExpanded(true);
    requestAnimationFrame(() => {
      const area = scrollRef.current;
      const block = blockRefs.current.get(target.id);
      if (!area || !block) return;
      const anchor = block.closest('.lede-spread') ?? block;
      const top = target.page_idx === 0 ? 0
        : area.scrollTop + anchor.getBoundingClientRect().top - area.getBoundingClientRect().top - 16;
      area.scrollTo({ top, behavior: 'instant' });
      pageLanding.current = { id: target.id, top: area.scrollTop };
      setActivePageIdx(target.page_idx);
      setActiveBlockId(target.id);
      pushPdfSync(target.page_idx, target.bbox);
    });
  };
  const pageDivider = (block: PaperBlock) => (
    <div className="lede-ui-reset lede-page-divider">
      <button type="button" title={t.reader.comparePdf} onClick={() => {
        pushPdfSync(block.page_idx, block.bbox);
        changePanel('pdf', true);
      }}>Page {block.page_idx + 1}</button>
    </div>
  );

  const figureMap = useMemo(() => {
    const map = new Map<string, PaperBlock>();
    for (const blk of content?.blocks ?? []) {
      if (blk.type === 'asset' && blk.asset_url && blk.caption) {
        const key = extractCaptionFigureKey(blk.caption);
        if (key && !map.has(key)) map.set(key, blk);
      }
    }
    return map;
  }, [content]);

  const knownFigures = useMemo(() => new Set(figureMap.keys()), [figureMap]);
  const captionBlocks = useMemo(() => {
    const map = new Map<string, PaperBlock>();
    for (const blk of bodyBlocks) {
      if (!/^\s*(?:Figure|Fig\.|Table|Tab\.|Algorithm|Alg\.)\s*\d+[A-Za-z]?\s*(?:[.:：·–—-]|$)/i.test(blk.text)) continue;
      const key = extractCaptionFigureKey(blk.text);
      if (key && !map.has(key)) map.set(key, blk);
    }
    return map;
  }, [bodyBlocks]);

  const captionIds = useMemo(() => new Set(Array.from(captionBlocks.values(), b => b.id)), [captionBlocks]);
  const showFigureSource = useCallback((blk: PaperBlock) => {
    setFigureState(null);
    showingFigureSource.current = true;
    changePanel('pdf', true);
    pushPdfSync(blk.page_idx, blk.bbox);
  }, [changePanel, pushPdfSync]);

  const handleFigureInteract = useCallback(
    (info: ClickedFigureInfo, trigger: 'hover' | 'click') => {
      if (trigger === 'hover' && holdPreview.current) return;
      if (trigger === 'click') dismissFloating();
      else setCitationState(null);
      const figure = figureMap.get(info.figKey);
      const blk = figure ?? captionBlocks.get(info.figKey) ?? blockIndex.get(info.sourceBlockId);
      if (!blk) return;
      if (!figure || blk.id === info.sourceBlockId || captionBlocks.get(info.figKey)?.id === info.sourceBlockId) {
        if (trigger === 'click') showFigureSource(blk);
        else setFigureState(prev => prev?.locked ? prev : null);
        return;
      }
      setFigureState((prev) => {
        if (trigger === 'hover' && prev?.locked) return prev;
        return { info, block: blk, locked: trigger === 'click' };
      });
    },
    [figureMap, blockIndex, captionBlocks, showFigureSource, dismissFloating],
  );

  const handleQuoteToNote = useCallback(
    (hl: Highlight) => {
      const blk = content?.blocks.find((b) => b.id === hl.block_id);
      const pageLabel = blk ? `p.${blk.page_idx + 1}` : '';
      const cleanQuote = hl.quote.replace(/\s+/g, ' ').trim();
      const lines = [`> ${cleanQuote}`];
      if (pageLabel) lines.push(`> — ${pageLabel}`);
      if (hl.comment.trim()) lines.push('', hl.comment.trim());
      const snippet = lines.join('\n');
      const nextNote = noteMd.trim() ? `${noteMd.trimEnd()}\n\n${snippet}\n` : `${snippet}\n`;
      handleNoteChange(nextNote);
      changePanel('notes', true, true);
      setNotesTab('note');
      setActiveHl(null);
      showToast(t.reader.quotedToNote);
    },
    [content, handleNoteChange, noteMd, t.reader.quotedToNote, changePanel],
  );

  const handleImportAllHighlights = useCallback(() => {
    if (highlights.length === 0) return;
    const chunks: string[] = [];
    for (const hl of highlights) {
      const cleanQuote = hl.quote.replace(/\s+/g, ' ').trim();
      if (!cleanQuote) continue;
      if (noteMd.includes(cleanQuote)) continue;
      const blk = content?.blocks.find((b) => b.id === hl.block_id);
      const pageLabel = blk ? `p.${blk.page_idx + 1}` : '';
      const lines = [`> ${cleanQuote}`];
      if (pageLabel) lines.push(`> — ${pageLabel}`);
      if (hl.comment.trim()) lines.push('', hl.comment.trim());
      chunks.push(lines.join('\n'));
    }
    if (chunks.length === 0) {
      showToast(t.reader.noteNoNewHighlightsToast);
      return;
    }
    const section = `## ${t.reader.tabHighlights}\n\n${chunks.join('\n\n')}`;
    const nextNote = noteMd.trim() ? `${noteMd.trimEnd()}\n\n${section}\n` : `${section}\n`;
    handleNoteChange(nextNote);
    showToast(t.reader.noteImportedHighlightsToast);
  }, [
    content,
    handleNoteChange,
    highlights,
    noteMd,
    t.reader.noteImportedHighlightsToast,
    t.reader.noteNoNewHighlightsToast,
    t.reader.tabHighlights,
  ]);

  const findHits = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!findOpen || !q || !content) return [] as Array<{ blockId: string; start: number; end: number }>;
    const hits: Array<{ blockId: string; start: number; end: number }> = [];
    for (const blk of content.blocks) {
      const hay = (blk.type === 'asset' ? blk.caption || '' : blk.text || '').toLowerCase();
      if (!hay) continue;
      let idx = 0;
      while (idx <= hay.length - q.length) {
        const pos = hay.indexOf(q, idx);
        if (pos === -1) break;
        hits.push({ blockId: blk.id, start: pos, end: pos + q.length });
        idx = pos + Math.max(1, q.length);
      }
    }
    return hits;
  }, [content, findOpen, findQuery]);

  const safeFindIdx = findHits.length > 0 ? ((findIndex % findHits.length) + findHits.length) % findHits.length : 0;

  const findSpansByBlock = useMemo(() => {
    const map = new Map<string, FindMatchSpan[]>();
    if (findHits.length === 0) return map;
    findHits.forEach((hit, idx) => {
      const arr = map.get(hit.blockId) ?? [];
      arr.push({ start: hit.start, end: hit.end, active: idx === safeFindIdx });
      map.set(hit.blockId, arr);
    });
    return map;
  }, [findHits, safeFindIdx]);

  useEffect(() => {
    setFindIndex(0);
  }, [findQuery]);

  useEffect(() => {
    if (!findOpen || findHits.length === 0) return;
    const activeHit = findHits[safeFindIdx];
    if (activeHit) {
      jumpToBlock(activeHit.blockId);
    }
  }, [findOpen, findHits, safeFindIdx, jumpToBlock]);

  const saveOneLiner = async (nextVal?: string) => {
    if (!paper) return;
    const cleaned = (nextVal ?? oneLinerDraft).trim();
    if (cleaned === (paper.one_liner || '').trim()) return;
    setOneLinerSaving(true);
    try {
      const upd = await api.updatePaper(paper.id, { one_liner: cleaned });
      setPaper(upd);
      setOneLinerDraft(upd.one_liner || '');
      showToast(t.meta.saved);
    } finally {
      setOneLinerSaving(false);
    }
  };

  const markPaperDone = async () => {
    if (!paper) return;
    const nextStatus: ReadingStatus = paper.reading_status === 'done' ? 'reading' : 'done';
    const upd = await api.updatePaper(paper.id, { reading_status: nextStatus });
    setPaper(upd);
  };

  const isTwoCol = prefs.columns === 'two';
  const effectiveAlign = prefs.textAlign ?? 'auto';
  const proseStyle = {
    fontSynthesisWeight: prefs.fontFamily.startsWith('local:') ? 'auto' : 'none',
    ...emphasisStyle(prefs),
    '--reader-size': `${prefs.fontSize}px`,
    '--reader-leading': String(isTwoCol ? Math.max(1.52, Number((prefs.lineHeight - 0.04).toFixed(2))) : prefs.lineHeight),
    '--reader-measure': `${prefs.measure}ch`,
  } as CSSProperties;

  const savedWordMatch = wordState
    ? vocab.find(
        (v) =>
          v.block_id === wordState.info.blockId &&
          v.start_offset === wordState.info.startOffset &&
          v.end_offset === wordState.info.endOffset,
      )
    : undefined;

  if (preview && paper) {
    return (
      <PaperPreview
        paper={paper}
        error={loadError}
        ready={paper.parse_status === 'ready' && Boolean(content)}
        onBack={onBack}
        onRead={(pageIdx) => {
          previewPage.current = pageIdx;
          setPreview(false);
          setPdfOpen(false);
        }}
        onRetry={paper.parse_status === 'failed' ? handleReparse : loadPaper}
      />
    );
  }

  return (
    <div
      className="lede-shell lede-reader-shell flex h-full w-full flex-col overflow-hidden"
      data-toc-open={tocOpen}
      data-pdf-open={pdfOpen}
      data-notes-open={notesOpen}
      data-active={isActive}
      data-focus={focusMode}
    >
      <ReaderTopBar
        previewSource={{ blocks: bodyBlocks, activeBlockId, authorBlocks, captionIds, vocabByBlock }}
        paperId={paperId}
        title={content?.toc.find(item => item.block_id === activeTocId)?.text || paper?.title || '…'}
        readingStatus={paper?.reading_status}
        onCycleStatus={cyclePaperStatus}
        currentPage={activePageIdx}
        pageCount={content?.page_count ?? paper?.page_count ?? 0}
        onJumpPage={page => {
          const target = starts.find(block => block.page_idx === page - 1);
          if (target) { turnToPage(target); return; }
          // Some PDF pages have no reflowable text (e.g. a full-page scan).
          pushPdfSync(page - 1, null);
          changePanel('pdf', true);
          showToast(lang === 'zh' ? '这一页没有可排版的正文，已打开原 PDF' : 'No reader text on this page. Showing the original PDF.');
        }}
        onPreviousPage={previousPage && (() => turnToPage(previousPage))}
        onNextPage={nextPage && (() => turnToPage(nextPage))}
        isSample={paper?.is_sample ?? false}
        tocOpen={tocOpen}
        onToggleToc={() => changePanel('toc', !tocOpen, true)}
        pdfOpen={pdfOpen}
        onTogglePdf={() => changePanel('pdf', !pdfOpen)}
        notesOpen={notesOpen}
        unsavedNote={unsavedNote}
        onToggleNotes={() => {
          if (unsavedNote && (!notesOpen || notesTab !== 'note')) {
            setNotesTab('note');
            changePanel('notes', true, true);
          } else {
            changePanel('notes', !notesOpen, true);
          }
        }}
        focusMode={focusMode}
        onToggleFocus={toggleFocusMode}
        onOpenFind={() => {
          setFindOpen(true);
          window.requestAnimationFrame(() => {
            findInputRef.current?.focus();
            findInputRef.current?.select();
          });
        }}
        highlightCount={highlights.length}
        prefs={prefs}
        onPrefsChange={updatePrefs}
        pageWidth={pageWidth}
        theme={theme}
        onThemeChange={onThemeChange}
        onBack={onBack}
        onOpenVocab={onOpenVocab}
        onOpenSettings={() => onOpenSettings(false)}
        onEditMeta={() => setMetaDrawerOpen(true)}
        onCopyBibtex={() => void handleCopyBibtex()}
        onReparse={handleReparse}
        onExportMd={exportMarkdown}
        onViewExtractedText={() => openExtractedText().catch(() => {})}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      {/* Ultra-thin calm reading progress hairline */}
      <div className="h-[2px] w-full shrink-0 bg-[var(--border)]/50">
        <div
          ref={progressBar}
          className="h-full origin-left bg-[var(--accent)] transition-transform duration-150 ease-out"
          style={{ transform: 'scaleX(0)' }}
        />
      </div>

      <div className="lede-reader-workspace relative flex min-h-0 flex-1 overflow-hidden" data-overlay={layout.overlay}>
        {layout.overlay && lastPanel && (
          <button
            type="button"
            aria-label={lang === 'zh' ? '关闭侧栏' : 'Close sidebar'}
            className="absolute inset-0 z-10 bg-black/20"
            onClick={() => changePanel(lastPanel, false)}
          />
        )}
        {/* Left collapsible TOC */}
        <ReaderOutline
          key={paperId}
          items={content?.toc ?? []}
          width={layout.toc}
          isActive={isActive}
          activeId={activeTocId}
          onNavigate={id => {
            requestedSection.current = id;
            if (tailSection) setTailSection(id);
            if (layout.overlay) changePanel('toc', false);
            jumpToBlock(id);
          }}
        />
        {tocOpen && (
          <ResizableHandle
            side="left"
            width={layout.toc}
            min={180}
            max={320}
            defaultWidth={228}
            onChange={(w) => { rememberLine(); setTocWidth(w); }}
            onCommit={(w) => localStorage.setItem('lede.tocW', String(w))}
          />
        )}

        {/* Center interactive bionic reading surface */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <main
          ref={scrollRef}
          tabIndex={-1}
          onScroll={handleCanvasScroll}
          onPointerDown={(e) => {
            if (e.button === 0) {
              pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
              didDragRef.current = false;
            }
          }}
          onPointerMove={(e) => {
            const start = pointerDownPosRef.current;
            if (!start || didDragRef.current) return;
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) {
              didDragRef.current = true;
              setIsSelecting(true);
            }
          }}
          onMouseDown={(e) => {
            // Double-clicking a margin must not select a nearby word and
            // trigger the selection toolbar or the cross-paragraph warning.
            if (e.detail > 1 && e.target === e.currentTarget) e.preventDefault();
            if (!(e.target as HTMLElement).closest('[data-floating-overlay="true"]')) {
              setFootnote(null);
              setSelAnchor(null);
              setWordState(null);
              setSentenceState(null);
              setCitationState(null);
              setFigureState(null);
              setActiveHl(null);
            }
          }}
          onMouseUp={event => {
            if (event.target !== event.currentTarget || didDragRef.current) handleProseMouseUp();
          }}
          className="lede-reader-stage lede-scroll relative min-w-0 flex-1 overflow-y-auto py-0 sm:py-6"
        >
          {loading ? (
            <div className="flex h-64 items-center justify-center text-[var(--ink-faint)]">
              <Loader2 className="h-5 w-5 animate-spin" />
            </div>
          ) : loadError ? (
            <div className="mx-auto max-w-lg py-20 text-center text-[13.5px] text-[var(--danger)]">
              <p>{loadError}</p>
              <button type="button" onClick={loadPaper} className="mt-3 rounded border border-[var(--border-strong)] px-3 py-1">
                {t.library.retry}
              </button>
            </div>
          ) : (
            paper &&
            content && (
              <article
                ref={sheetRef}
                lang="en"
                className={`lede-prose lede-paper-sheet mx-auto my-0 py-9 sm:py-12 ${
                  pdfOpen || notesOpen ? 'px-6 sm:px-9' : 'px-7 sm:px-14 lg:px-16'
                }`}
                style={{
                  ...proseStyle,
                  width: sheetWidth(prefs, pdfOpen || notesOpen),
                }}
                data-bionic={prefs.preset === 'off' ? 'off' : 'on'}
                data-columns={prefs.columns}
                data-align={effectiveAlign}
                data-peeking={peeking ? 'true' : 'false'}
                data-selecting={isSelecting ? 'true' : 'false'}
              >
                {/* Editorial masthead */}
                <header className="lede-masthead lede-ui-reset">
                  {paper.parse_error_code && (
                    <p role="status" className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-2 text-[12.5px]">
                      {lang === 'zh' ? '重新解析未完成，已保留上次的正文和批注。' : 'Reparse incomplete. The previous text and annotations are preserved.'}
                      {' '}{paper.parse_error}
                    </p>
                  )}
                  <div className="lede-journal flex flex-wrap items-center gap-2 text-[12px] empty:hidden">
                    {paper.venue_short && (
                      <span
                        title={paper.venue}
                        className="rounded-md bg-[var(--accent-soft)] px-2.5 py-0.5 font-medium text-[var(--accent)]"
                      >
                        {paper.venue_short}
                        {paper.year ? ` ${paper.year}` : ''}
                      </span>
                    )}
                    {!paper.venue_short && paper.year && (
                      <span className="rounded-md bg-[var(--shell)] px-2 py-0.5 tabular-nums text-[var(--ink-secondary)]">
                        {paper.year}
                      </span>
                    )}
                    {paper.arxiv_id && (
                      <span className="text-[var(--ink-faint)]" style={{ fontFamily: 'var(--font-mono)' }}>
                        arXiv:{paper.arxiv_id}
                      </span>
                    )}
                    {paper.doi && <span className="truncate text-[var(--ink-faint)]">DOI {paper.doi}</span>}
                    {estimatedMinutes > 0 && (
                      <span className="inline-flex items-center gap-1 text-[var(--ink-faint)] tabular-nums">
                        <Clock className="h-3 w-3 opacity-75" aria-hidden="true" />
                        {lang === 'zh' ? `约 ${estimatedMinutes} 分钟` : `~${estimatedMinutes} min`}
                      </span>
                    )}
                    {!paper.is_sample && (
                      <button
                        type="button"
                        onClick={() => void handleCopyBibtex()}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--shell-hover)] hover:text-[var(--accent)]"
                        title={lang === 'zh' ? '复制本文 BibTeX 引用' : 'Copy BibTeX citation'}
                      >
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        BibTeX
                      </button>
                    )}
                    {bodyPages[0]?.pageIdx === 0 && pageDivider(bodyPages[0].blocks[0])}
                  </div>
                  <h1 className="font-semibold text-[var(--ink-anchor)]">
                    {paper.title}
                  </h1>
                  {paper.authors.length > 0 && !authorBlocks.size && (
                    <div className="lede-authors flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[var(--ink-secondary)]">
                      {paper.authors.map((author, idx) => (
                        <span key={`${author}-${idx}`} className="inline-flex items-center gap-1">
                          <span title={idx === 0 ? t.reader.firstAuthorTag : undefined}>{author}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {paper.one_liner && (
                    <p className="lede-summary">
                      {paper.one_liner}
                    </p>
                  )}
                  {paper.abstract && !bodyBlocks.some((b) => b.type === 'abstract') && (
                    <div className="lede-abstract">
                      <div className="mb-1.5 text-[11px] font-semibold tracking-[0.08em] uppercase text-[var(--accent)]">
                        {t.reader.abstract}
                      </div>
                      <p
                        className="m-0"
                        style={{ fontFamily: 'var(--reader-font)' }}
                      >
                        {paper.abstract}
                      </p>
                    </div>
                  )}
                </header>

                {readerGuideOpen && !focusMode && (
                  <aside className="lede-reading-hint lede-ui-reset">
                    {paper.is_sample ? (
                      <button
                        type="button"
                        className="lede-inline-action"
                        onClick={() => {
                          const target = blockRefs.current.get('p1-b2')?.querySelector<HTMLElement>('[data-sample-word="true"]');
                          if (!target) return;
                          window.getSelection()?.removeAllRanges();
                          target.scrollIntoView({ block: 'center', behavior: 'instant' });
                          target.click();
                        }}
                      >
                        <Languages className="h-3.5 w-3.5" />
                        {lang === 'zh' ? '查看 prosody 的释义' : 'Look up “prosody”'}
                      </button>
                    ) : showLlmGuide ? (
                      <button type="button" className="lede-inline-action" onClick={() => onOpenSettings(true)}>
                        {t.library.llmGuideBtn}
                      </button>
                    ) : <span>{t.reader.guideBarClickWord}</span>}
                    <span>{lang === 'zh' ? '划选文字可记表达、写批注' : 'Select text to save a phrase or annotate'}</span>
                    <span>{t.reader.guideBarCtrlWheel}</span>
                    <button
                      type="button"
                      className="lede-hide-hint lede-tb-btn"
                      title={t.reader.guideBarDismiss}
                      aria-label={t.reader.guideBarDismiss}
                      onClick={() => {
                        setReaderGuideOpen(false);
                        localStorage.setItem('lede.readerGuideDismissed', 'true');
                      }}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </aside>
                )}

                {/* Body blocks grouped by source page so two-column mode reads cleanly spread by spread */}
                <div className="lede-pages" data-long-paper={bodyPages.length > 12 && !findOpen ? 'true' : undefined}>
                  {bodyPages.map((group) => {
                    const flowUnits = groupSpreadFlow(group.blocks);
                    const handlePaperTocJump = (entry: PaperTocEntry) => {
                      const target = resolvePaperTocTarget(entry, content?.toc ?? [], starts, content?.blocks ?? []);
                      if (target.blockId) {
                        jumpToBlock(target.blockId, activeBlockId || undefined);
                      } else if (target.pageIdx !== undefined) {
                        pushPdfSync(target.pageIdx, null);
                        changePanel('pdf', true);
                      }
                    };
                    const renderFlowBlock = (blk: PaperBlock, inCallout = false) => {
                      const isWideAsset =
                        blk.type === 'asset' &&
                        (blk.bbox[2] - blk.bbox[0] >= 620 ||
                          (blk.width != null && blk.height != null && blk.height > 0 && blk.width / blk.height >= 1.85));

                      const blkHighlights = highlightsByBlock.get(blk.id) ?? NO_HIGHLIGHTS;
                      const blkVocab = vocabByBlock.get(blk.id) ?? NO_VOCAB;
                      const blkPinned = pinnedByBlock.get(blk.id) ?? [];
                      const activeWordRange =
                        wordState?.info.blockId === blk.id
                          ? { start: wordState.info.startOffset, end: wordState.info.endOffset }
                          : null;
                      const flashed = flashedBlockId === blk.id;
                      const setEl = blockSetters.get(blk.id);

                      if (blk.type === 'toc' && blk.toc_entries && blk.toc_entries.length > 0) {
                        return (
                          <PaperTocCard
                            key={blk.id}
                            block={blk}
                            lang={lang}
                            flashed={flashed}
                            blockRef={setEl}
                            onSelectEntry={handlePaperTocJump}
                          />
                        );
                      }

                      if (blk.type === 'asset' && blk.asset_url) {
                        const isInk = blk.asset_kind === 'ink';
                        const isFigure = blk.asset_label !== 'display_formula' && blk.asset_label !== 'inline_formula';
                        return (
                          <figure
                            key={blk.id}
                            ref={setEl}
                            className={`lede-spread-asset relative my-5 scroll-mt-20 ${isWideAsset ? 'lede-spread-span-all' : ''} ${flashed ? 'lede-flash' : ''}`}
                          >
                            <button
                              type="button"
                              title={t.reader.zoomFigure}
                              aria-label={blk.caption ? t.reader.zoomFigure + ' · ' + blk.caption : t.reader.zoomFigure}
                              className={`lede-figure-media ${isInk ? 'py-2' : 'asset-figure-frame'}`}
                              onClick={() => openLightbox(blk.asset_url!, blk.caption || '')}
                            >
                              <img
                                src={blk.asset_url}
                                width={blk.width}
                                height={blk.height}
                                alt={blk.caption || blk.asset_label || 'paper figure'}
                                loading="lazy"
                                decoding="async"
                                className={
                                  isInk
                                    ? 'asset-ink mx-auto cursor-zoom-in'
                                    : 'mx-auto block max-w-full cursor-zoom-in rounded-md'
                                }
                              />
                            </button>
                            {(isFigure || blk.caption) && (
                              <figcaption className="mt-2.5 flow-root text-left text-[0.83em] leading-[1.6] text-[var(--ink-muted)]">
                                <FigureActions block={blk} onSource={showFigureSource} />
                                {blk.caption && <BionicText
                                  paperId={paperId}
                                  blockId={blk.id}
                                  text={blk.caption}
                                  isSample={paper.is_sample}
                                  bionicEnabled
                                  fixation={fixationOpts}
                                  knownRefs={knownRefs}
                                  knownFigures={knownFigures}
                                  highlights={blkHighlights}
                                  vocabs={blkVocab}
                                  findMatches={findSpansByBlock.get(blk.id)}
                                  activeWordRange={activeWordRange}
                                  onWordClick={handleWordClick}
                                  onHighlightClick={handleHighlightClick}
                                  onSentenceShiftClick={handleSentenceShiftClick}
                                  onCitationInteract={handleCitationInteract}
                                  onFigureInteract={handleFigureInteract}
                                  wasDragged={wasDragged}
                                />}
                              </figcaption>
                            )}
                          </figure>
                        );
                      }

                      if (inCallout && blk.callout_role === 'title') {
                        return (
                          <div
                            key={blk.id}
                            ref={setEl}
                            className={`lede-callout-title scroll-mt-20 ${flashed ? 'lede-flash' : ''}`}
                          >
                            {blk.text}
                          </div>
                        );
                      }

                      if (blk.type === 'heading' || blk.type === 'title') {
                        const lvl = blk.level ?? 1;
                        const headingCls =
                          lvl === 1
                            ? 'mt-10 mb-2 text-[1.3em] leading-[1.35] font-semibold tracking-[-0.015em]'
                            : lvl === 2
                              ? 'mt-7 mb-1.5 text-[1.12em] leading-[1.4] font-semibold tracking-[-0.01em]'
                              : 'mt-5 mb-1 text-[1.02em] leading-[1.45] font-semibold';
                        return (
                          <h2
                            key={blk.id}
                            ref={setEl}
                            className={`lede-spread-heading relative scroll-mt-20 text-[var(--ink)] ${blk.type === 'title' ? 'lede-spread-span-all' : ''} ${headingCls} ${flashed ? 'lede-flash' : ''}`}
                          >
                            {blk.text}
                          </h2>
                        );
                      }

                      const byline = authorBlocks.has(blk.id);
                      const isListItem = blk.type === 'list_item';
                      const foldAt = byline && !blkVocab.length && !blkHighlights.length && !blkPinned.length &&
                        !findSpansByBlock.has(blk.id) ? affiliationStart(blk.text) : undefined;
                      const wrapCls = byline
                        ? 'lede-byline lede-spread-span-all'
                        : blk.type === 'abstract'
                          ? 'lede-abstract lede-spread-span-all'
                          : blk.type === 'footnote'
                            ? `lede-footnote border-t border-[var(--border)] pt-2 text-[0.82em] leading-[1.6] text-[var(--ink-muted)] ${blk.page_idx === 0 ? 'lede-spread-span-all' : ''}`
                            : isListItem
                              ? 'lede-list-item'
                              : '';

                      return (
                        <div
                          key={blk.id}
                          ref={setEl}
                          className={`lede-spread-item relative scroll-mt-20 ${wrapCls} ${flashed ? 'lede-flash' : ''}`}
                        >
                          {captionIds.has(blk.id) && <FigureActions block={blk} onSource={showFigureSource} />}
                          {isListItem ? (
                            <div className="lede-list-row">
                              <span className="lede-list-marker" aria-hidden="true">
                                {blk.list_marker || '•'}
                              </span>
                              <p className="m-0 min-w-0">
                                <BionicText
                                  paperId={paperId}
                                  blockId={blk.id}
                                  text={blk.text}
                                  isSample={paper.is_sample}
                                  bionicEnabled
                                  raisedOffsets={group.superscripts.get(blk.id)}
                                  footnotes={group.footnotes}
                                  onFootnote={handleFootnote}
                                  fixation={fixationOpts}
                                  knownRefs={knownRefs}
                                  knownFigures={knownFigures}
                                  highlights={blkHighlights}
                                  vocabs={blkVocab}
                                  findMatches={findSpansByBlock.get(blk.id)}
                                  activeWordRange={activeWordRange}
                                  onWordClick={handleWordClick}
                                  onHighlightClick={handleHighlightClick}
                                  onSentenceShiftClick={handleSentenceShiftClick}
                                  onCitationInteract={handleCitationInteract}
                                  onFigureInteract={handleFigureInteract}
                                  wasDragged={wasDragged}
                                />
                              </p>
                            </div>
                          ) : (
                            <p className="m-0">
                              <BionicText
                                paperId={paperId}
                                blockId={blk.id}
                                text={foldAt !== undefined && !affiliations ? blk.text.slice(0, foldAt) : blk.text}
                                isSample={paper.is_sample}
                                bionicEnabled={!byline && blk.type !== 'reference'}
                                raisedOffsets={group.superscripts.get(blk.id)}
                                footnotes={byline || blk.type === 'footnote' ? undefined : group.footnotes}
                                onFootnote={handleFootnote}
                                fixation={fixationOpts}
                                knownRefs={knownRefs}
                                knownFigures={knownFigures}
                                highlights={blkHighlights}
                                vocabs={blkVocab}
                                findMatches={findSpansByBlock.get(blk.id)}
                                activeWordRange={activeWordRange}
                                onWordClick={handleWordClick}
                                onHighlightClick={handleHighlightClick}
                                onSentenceShiftClick={handleSentenceShiftClick}
                                onCitationInteract={handleCitationInteract}
                                onFigureInteract={handleFigureInteract}
                                wasDragged={wasDragged}
                              />
                            </p>
                          )}

                          {foldAt !== undefined && (
                            <button type="button" aria-expanded={affiliations} className="lede-affiliations"
                              onClick={() => setAffiliations(open => !open)}>
                              {t.vocab.affiliations}{affiliations ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                            </button>
                          )}
                          {/* Pinned per-sentence contextual translations folded subtly below block */}
                          {blkPinned.length > 0 && (
                            <div className="lede-ui-reset mt-2.5 space-y-1.5">
                              {blkPinned.map((pin) => (
                                <div
                                  key={pin.id}
                                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-2"
                                >
                                  <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--ink-muted)]">
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const upd = await api.updatePinnedTranslation(pin.id, {
                                          collapsed: !pin.collapsed,
                                        });
                                        setPinned((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                                      }}
                                      className="inline-flex min-w-0 items-center gap-1.5 text-left font-medium text-[var(--accent)]"
                                    >
                                      {pin.collapsed ? (
                                        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                                      ) : (
                                        <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                                      )}
                                      <span>{t.reader.pinnedLabel}</span>
                                      {pin.collapsed && (
                                        <span className="truncate font-normal text-[var(--ink-faint)]">
                                          · {pin.translation}
                                        </span>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      title={t.reader.unpin}
                                      onClick={async () => {
                                        await api.deletePinnedTranslation(pin.id);
                                        setPinned((prev) => prev.filter((x) => x.id !== pin.id));
                                      }}
                                      className="rounded p-0.5 text-[var(--ink-faint)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </div>
                                  {!pin.collapsed && (
                                    <div className="mt-1.5 space-y-1 pl-5">
                                      <p className="m-0 text-[13.5px] leading-relaxed text-[var(--ink)]">
                                        {pin.translation}
                                      </p>
                                      {pin.note && (
                                        <p className="m-0 text-[12px] text-[var(--ink-muted)]">{pin.note}</p>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    };

                    return (
                    <section key={group.pageIdx} className="lede-spread">
                      {group.pageIdx > 0 && pageDivider(group.blocks[0])}
                      <div className="lede-spread-body">
                        {flowUnits.map((unit) => {
                          if (unit.kind === 'callout') {
                            return (
                              <aside key={unit.groupId} className="lede-callout-card">
                                {unit.blocks.map((cb) => renderFlowBlock(cb, true))}
                              </aside>
                            );
                          }
                          return renderFlowBlock(unit.block, false);
                        })}
                      </div>
                    </section>
                    );
                  })}
                </div>

                {/* Quiet end-of-body wrap-up strip */}
                <section className="lede-ui-reset mt-12 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <span className="text-[12.5px] font-medium text-[var(--ink-secondary)]">
                      {t.reader.wrapUpTitle}
                    </span>
                    <button
                      type="button"
                      onClick={markPaperDone}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                        paper.reading_status === 'done'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]'
                          : 'bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]'
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                      {paper.reading_status === 'done' ? t.reader.wrapUpDone : t.reader.wrapUpMarkDone}
                    </button>
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <input
                      type="text"
                      value={oneLinerDraft}
                      onChange={(e) => setOneLinerDraft(e.target.value)}
                      onBlur={() => saveOneLiner()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          saveOneLiner();
                        }
                      }}
                      placeholder={t.reader.wrapUpOneLiner}
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    {oneLinerSaving && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />}
                  </div>
                </section>

                {/* Collapsible References section */}
                {refBlocks.length > 0 && (
                  <section className="lede-ui-reset mt-14 border-t border-[var(--border)] pt-6">
                    <div className="mb-3 flex items-center justify-between">
                      <h2
                        ref={refHeading ? blockSetters.get(refHeading.id) : undefined}
                        className="text-[18px] font-semibold text-[var(--ink)]"
                        style={{ fontFamily: 'var(--font-reading-serif)' }}
                      >
                        {t.reader.references}{' '}
                        <span className="text-[13px] font-normal text-[var(--ink-faint)]">({refBlocks.length})</span>
                      </h2>
                      <button
                        type="button"
                        onClick={() => setRefsExpanded((e) => !e)}
                        className="rounded-lg border border-[var(--border)] px-3 py-1 text-[12px] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                      >
                        {refsExpanded ? t.reader.collapseRefs : t.reader.expandRefs}
                      </button>
                    </div>
                    {refsExpanded && (
                      <ol className="space-y-2.5 pl-0 list-none text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                        {refBlocks.map((rb, index) => (
                          <li
                            key={rb.id}
                            ref={blockSetters.get(rb.id)}
                            className={`scroll-mt-20 px-2 py-1 ${flashedBlockId === rb.id ? 'lede-flash' : ''}`}
                          >
                            {rb.page_idx !== (refBlocks[index - 1]?.page_idx ?? bodyPages.at(-1)?.pageIdx) && pageDivider(rb)}
                            {rb.text}
                          </li>
                        ))}
                      </ol>
                    )}
                  </section>
                )}

                <div className="h-24" />
              </article>
            )
          )}

          {peeking && (
            <div className="pointer-events-none fixed bottom-5 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[var(--border-strong)] bg-[var(--elevated)] px-4 py-1.5 text-[12px] text-[var(--ink-secondary)] shadow-[var(--shadow-popover)]">
              {t.reader.peekingBanner}
            </div>
          )}

          {returnBlockId && !peeking && (
            <button
              type="button"
              onClick={() => {
                const target = returnBlockId;
                setReturnBlockId(null);
                const source = sourceForJump.current;
                sourceForJump.current = null;
                if (source?.id === target) recall(target, source.offset);
                else jumpToBlock(target);
              }}
              className="fixed bottom-5 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] shadow-[var(--shadow-popover)] hover:bg-[var(--accent-hover)]"
            >
              <CornerUpLeft className="h-3.5 w-3.5" />
              {t.reader.returnBack}
            </button>
          )}

          {toast && (
            <div className="pointer-events-none fixed top-16 left-1/2 z-40 -translate-x-1/2 rounded-full border border-[var(--border-strong)] bg-[var(--elevated)] px-4 py-1.5 text-[12.5px] text-[var(--ink)] shadow-[var(--shadow-popover)]">
              {toast}
            </div>
          )}

          {zoomOsd && (
            <div role="status" className="lede-zoom-notice pointer-events-none fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--elevated)]/95 px-3.5 py-1.5 text-[12px] font-medium tabular-nums text-[var(--ink)] shadow-[var(--shadow-popover)] backdrop-blur-sm">
              <span>{zoomOsd}</span>
              {zoomHint && <span className="text-[11px] font-normal text-[var(--ink-muted)]">· {zoomHint}</span>}
            </div>
          )}
        </main>

        {/* Anchored inside the center reading canvas so Ctrl+F never overlaps right sidebars */}
        {findOpen && (
          <div
            data-floating-overlay="true"
            className="absolute top-3 right-5 z-30 flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)]/96 px-2.5 py-1.5 text-[12.5px] shadow-[var(--shadow-popover)] backdrop-blur-sm"
          >
            <Search className="h-3.5 w-3.5 shrink-0 text-[var(--ink-faint)]" />
            <input
              ref={findInputRef}
              autoFocus
              type="text"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && findHits.length > 0) {
                  e.preventDefault();
                  setFindIndex((i) => i + (e.shiftKey ? -1 : 1));
                } else if (e.key === 'Escape') {
                  setFindOpen(false);
                  setFindQuery('');
                }
              }}
              placeholder={t.reader.findPlaceholder}
              className="w-44 border-0 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--ink-faint)] focus:outline-none"
            />
            <span className="min-w-[44px] text-right text-[11.5px] tabular-nums text-[var(--ink-faint)]">
              {findQuery.trim()
                ? findHits.length > 0
                  ? `${safeFindIdx + 1}/${findHits.length}`
                  : t.reader.findNoMatch
                : ''}
            </span>
            <button
              type="button"
              disabled={findHits.length === 0}
              onClick={() => setFindIndex((i) => i - 1)}
              aria-label="Previous match"
              className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)] disabled:opacity-35"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={findHits.length === 0}
              onClick={() => setFindIndex((i) => i + 1)}
              aria-label="Next match"
              className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)] disabled:opacity-35"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setFindOpen(false);
                setFindQuery('');
              }}
              aria-label="Close find"
              className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Whisper-quiet focus-mode orientation & exit pill */}
        {focusMode && !loading && content && (
          <button
            type="button"
            onClick={toggleFocusMode}
            title={t.reader.exitFocusMode}
            className="absolute right-5 bottom-4 z-20 inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--elevated)]/85 px-3 py-1 text-[11.5px] tabular-nums text-[var(--ink-muted)] opacity-45 shadow-[var(--shadow-sm)] backdrop-blur-xs transition-opacity hover:border-[var(--border-strong)] hover:text-[var(--ink)] hover:opacity-100 focus-visible:opacity-100"
          >
            <span>p.{activePageIdx + 1}/{content.page_count}</span>
            <span className="text-[var(--border-strong)]">·</span>
            <span>{lang === 'zh' ? '退出专注' : 'Exit focus'}</span>
            <kbd className="rounded border border-[var(--border)] px-1 text-[10px]">F</kbd>
          </button>
        )}
        </div>

        {/* Optional lazy-loaded Original PDF side comparison pane */}
        {pdfOpen && paper && (
          <>
            <ResizableHandle
              side="right"
              width={layout.pdf}
              min={320}
              max={680}
              defaultWidth={460}
              onChange={(w) => { rememberLine(); setPdfWidth(w); }}
              onCommit={(w) => localStorage.setItem('lede.pdfW', String(w))}
            />
            <PdfComparePane
              paperId={paperId}
              width={layout.pdf}
              syncedPageIdx={syncedPdf.pageIdx}
              syncedBbox={syncedPdf.bbox}
              syncSeq={syncedPdf.seq}
              onClose={() => changePanel('pdf', false)}
            />
          </>
        )}

        {/* Right collapsible notes & highlights sidebar */}
        {notesOpen && paper && (
          <>
            <ResizableHandle
              side="right"
              width={layout.notes}
              min={280}
              max={680}
              defaultWidth={360}
              onChange={(w) => { rememberLine(); setNotesWidth(w); }}
              onCommit={(w) => localStorage.setItem('lede.notesW', String(w))}
            />
            <NotesSidebar
              width={layout.notes}
              isWide={notesWidth >= 500}
              onToggleWide={() => {
                const next = notesWidth >= 500 ? 360 : 540;
                rememberLine();
                setNotesWidth(next);
                localStorage.setItem('lede.notesW', String(next));
              }}
              paper={paper}
              pageByBlock={pageByBlock}
              draft={draft}
              onExportMd={exportMarkdown}
              highlights={highlights}
              onJumpToBlock={(bid) => {
                if (layout.overlay) changePanel('notes', false);
                jumpToBlock(bid);
              }}
              onJumpToHighlight={handleJumpToHighlight}
              onSaveCard={handleSaveCard}
              onSendCardToNote={handleSendCardToNote}
              onUpdateHighlight={updateMark}
              onDeleteHighlight={async (id) => {
                await api.deleteHighlight(id);
                setHighlights((prev) => prev.filter((h) => h.id !== id));
              }}
              onQuoteToNote={handleQuoteToNote}
              onImportAllHighlights={handleImportAllHighlights}
              onClose={() => changePanel('notes', false, true)}
              activeTab={notesTab}
              onTabChange={setNotesTab}
            />
          </>
        )}
      </div>

      {footnote && (
        <ReadingAside anchor={footnote.rect} width={340} kind="footnote" onReturn={backToSentence}>
          <div className="lede-aside-label">{t.vocab.footnote}</div>
          <p className="lede-aside-example" lang="en">{footnote.text}</p>
        </ReadingAside>
      )}

      {/* Word lookup */}
      {wordState && (
        <ReadingAside anchor={wordState.info.rect} width={320} kind="word" onReturn={backToSentence}>
          <div className="lede-aside-label">{savedWordMatch?.kind === 'expression' ? t.vocab.phrase : t.vocab.inContext}</div>
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-baseline gap-1.5">
              <span
                className="lede-lookup-word font-semibold text-[var(--ink)]"
                style={{ fontFamily: 'var(--font-reading-serif)' }}
              >
                {wordState.result?.word || wordState.info.word}
              </span>
              {wordState.result?.phonetic && (
                <span className="text-[11.5px] text-[var(--ink-faint)]" style={{ fontFamily: 'var(--font-mono)' }}>
                  {wordState.result.phonetic}
                </span>
              )}
              {wordState.result?.pos && (
                <span className="text-[11.5px] italic text-[var(--accent)]">{wordState.result.pos}</span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => speakEnglish(wordState.info.word)}
                title={t.reader.pronounce}
                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--accent)]"
              >
                <Volume2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={backToSentence}
                aria-label="Close"
                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {wordState.loading ? (
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
              {t.reader.translating}
            </div>
          ) : wordState.error ? (
            <div className="mt-2.5 space-y-2">
              <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                {wordState.errorCode === 'LLM_NOT_CONFIGURED' ? t.reader.llmMissingHint : wordState.error}
              </p>
              <button type="button" disabled={savingSelection} onClick={() => saveSelection(wordState.info)}
                className="mr-2 inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-xs text-[var(--accent)]">
                <Bookmark size={14} />{t.reader.saveVocab}
              </button>
              {wordState.errorCode === 'LLM_NOT_CONFIGURED' && (
                <button
                  type="button"
                  onClick={() => {
                    setWordState(null);
                    onOpenSettings(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)]"
                >
                  <Settings className="h-3 w-3" />
                  {t.reader.openSettings}
                </button>
              )}
            </div>
          ) : (
            wordState.result && (
              <>
                <p className="mt-2 text-[14px] leading-snug font-medium text-[var(--ink)]">
                  {wordState.result.meaning || <button type="button" className="text-xs text-[var(--accent)]"
                    onClick={() => {
                      const { blockId, startOffset, endOffset, word, sentence, rect } = wordState.info;
                      void runSelectionTranslate(blockId, startOffset, endOffset, word, sentence, rect);
                    }}>{t.reader.translate}</button>}
                </p>
                {wordState.result.note && (
                  <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {wordState.result.note}
                  </p>
                )}
                {savedWordMatch && <VocabNote key={savedWordMatch.id} entry={savedWordMatch} onSaved={(id, note) => {
                  setVocab(prev => prev.map(v => v.id === id ? { ...v, note } : v));
                }} />}
                {wordState.info.sentence && <p className="lede-aside-example" lang="en">
                  {contextParts(wordState.info.sentence, wordState.info.word, wordState.result.lemma || '').map((part, i) =>
                    i % 2 ? <mark key={i}>{part}</mark> : part)}
                </p>}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5">
                  {wordState.saveError ? <span role="alert" className="text-[11px] text-[var(--danger)]">{wordState.saveError}</span> :
                    <span className="text-[11px] text-[var(--ink-faint)]">
                      {wordState.result.model === 'vocab' ? t.vocab.title : wordState.result.cached ? t.reader.cached : wordState.result.model}
                    </span>}
                  <button
                    type="button"
                    disabled={wordState.saving}
                    onClick={() => {
                      if (!savedWordMatch) { void handleSaveWord(); return; }
                      dismissFloating();
                      onOpenVocab(savedWordMatch.id);
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      savedWordMatch
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]'
                    }`}
                  >
                    {savedWordMatch ? (
                      <>
                        <BookmarkCheck className="h-3.5 w-3.5" />
                        {t.vocab.saved}
                      </>
                    ) : (
                      <>
                        {wordState.saving ? <Loader2 className="size-3.5 animate-spin" /> : <Bookmark className="size-3.5" />}
                        {t.reader.saveVocab}
                      </>
                    )}
                  </button>
                </div>
              </>
            )
          )}
        </ReadingAside>
      )}

      {/* Quick popover when clicking an existing highlight (recolor / comment / delete inline) */}
      {activeHl && (() => {
        const currentHl = highlights.find((h) => h.id === activeHl.id);
        if (!currentHl) return null;
        return (
          <div
            data-floating-overlay="true"
            style={clampFloatingPosition(activeHl.rect, activeHl.editing ? 300 : 312, activeHl.editing ? 150 : currentHl.comment ? 152 : 50, true)}
            className="fixed z-40 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] p-2 shadow-[var(--shadow-popover)]"
          >
            {activeHl.editing ? (
              <div className="w-[280px] space-y-2 p-1">
                <textarea
                  autoFocus
                  rows={2}
                  maxLength={4000}
                  value={activeHl.draft}
                  onChange={(e) => setActiveHl({ ...activeHl, draft: e.target.value })}
                  placeholder={t.reader.commentPlaceholder}
                  className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-[12.5px] focus:border-[var(--accent)] focus:outline-none"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveHl({ ...activeHl, editing: false })}
                    className="rounded-md px-2 py-1 text-[11.5px] text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
                  >
                    {t.reader.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (await updateMark(currentHl.id, { comment: activeHl.draft })) setActiveHl(null);
                    }}
                    className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)]"
                  >
                    {t.reader.saveComment}
                  </button>
                </div>
              </div>
            ) : (
              <div>
                {currentHl.comment && (
                  <p className="mb-1.5 max-h-24 max-w-[280px] overflow-y-auto whitespace-pre-wrap px-1 text-[12px] leading-snug text-[var(--ink-secondary)]">
                    {currentHl.comment}
                  </p>
                )}
                <div className="flex items-center gap-1.5 px-1">
                  <MarkStyles value={currentHl.style} onSelect={style => updateMark(currentHl.id, { style })} />
                  {(['amber', 'sage', 'slate', 'rose'] as HighlightColor[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`${t.reader.highlight} ${c}`}
                      onClick={() => updateMark(currentHl.id, { color: c })}
                      className={`h-4 w-4 rounded-full transition-transform hover:scale-115 ${
                        currentHl.color === c ? 'ring-2 ring-[var(--ink)] ring-offset-1' : 'opacity-75'
                      }`}
                      style={{ backgroundColor: SWATCH_DOT[c] }}
                    />
                  ))}
                  <span className="mx-0.5 h-4 w-px bg-[var(--border)]" />
                  <button
                    type="button"
                    title={t.reader.quoteToNote}
                    onClick={() => handleQuoteToNote(currentHl)}
                    className="rounded-md p-1 text-[var(--ink-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                  >
                    <Quote className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title={t.reader.annotate}
                    onClick={() => setActiveHl({ ...activeHl, editing: true, draft: currentHl.comment })}
                    className="rounded-md p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title={t.nav.delete}
                    onClick={async () => {
                      await api.deleteHighlight(currentHl.id);
                      setHighlights((prev) => prev.filter((h) => h.id !== currentHl.id));
                      setActiveHl(null);
                    }}
                    className="rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="mt-1.5 flex items-center gap-1 border-t border-[var(--border)] px-1 pt-1.5 text-[11px]">
                  <span className="shrink-0 text-[var(--ink-faint)]">{lang === 'zh' ? '卡片' : 'Card'}</span>
                  {CARD_FIELD_ORDER.map((f) => {
                    const active = currentHl.card_field === f;
                    const spec = CARD_FIELD_META[f];
                    return (
                      <button
                        key={f}
                        type="button"
                        aria-pressed={active}
                        onClick={async () => {
                          const next: CardField = active ? '' : f;
                          const ok = await updateMark(currentHl.id, {
                            card_field: next,
                            ...(next ? { color: spec.defaultColor } : {}),
                          });
                          if (ok && next) {
                            showToast(
                              lang === 'zh'
                                ? `已归入科研卡片 · ${cardFieldLabel(f, lang)}`
                                : `Filed to Card · ${cardFieldLabel(f, lang)}`,
                            );
                          }
                        }}
                        className={`rounded-full px-1.5 py-0.5 transition-colors ${
                          active
                            ? 'font-medium text-[var(--ink)] ring-1 ring-[var(--border-strong)]'
                            : 'text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]'
                        }`}
                        style={active ? { backgroundColor: spec.tintVar } : undefined}
                      >
                        {cardFieldLabel(f, lang, true)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Mini Selection Toolbar */}
      {selAnchor && !commentComposer && (
        <div
          data-floating-overlay="true"
          style={clampFloatingPosition(selAnchor.rect, 356, 126, true)}
          className="fixed z-40 w-[356px] rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] px-2.5 py-1.5 shadow-[var(--shadow-popover)]"
        >
          <div className="flex items-center justify-between gap-1 text-xs text-[var(--ink-secondary)]">
            <button type="button" className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 hover:bg-[var(--shell-hover)]"
              onClick={() => runSelectionTranslate(selAnchor.blockId, selAnchor.startOffset, selAnchor.endOffset,
                selAnchor.quote, selAnchor.sentence, selAnchor.rect)}>
              <Languages size={15} />{t.reader.translate}
            </button>
            <button type="button" disabled={savingSelection}
              onClick={() => saveSelection({ ...selAnchor, word: selAnchor.quote })}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--accent-soft)] px-2 py-1.5 font-medium text-[var(--accent)] hover:bg-[var(--shell-hover)]">
              <Bookmark size={15} />{/\s/.test(selAnchor.quote) ? t.vocab.saveExpression : t.vocab.saveWord}
            </button>
            <button type="button" className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 hover:bg-[var(--shell-hover)]"
              onClick={() => {
                setCommentComposer({ anchor: selAnchor, color: 'amber', style: 'highlight', text: '' });
                setSelAnchor(null);
              }}>
              <MessageSquarePlus size={15} />{t.reader.annotate}
            </button>
            <button
              type="button"
              title={lang === 'zh' ? '复制选中原文' : 'Copy selected text'}
              aria-label={lang === 'zh' ? '复制选中原文' : 'Copy selected text'}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(selAnchor.quote);
                  showToast(lang === 'zh' ? '已复制原文' : 'Copied text');
                } catch {
                  // ignore clipboard fallback
                }
                setSelAnchor(null);
              }}
              className="inline-flex items-center justify-center rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
            >
              <Copy size={14} />
            </button>
          </div>
          <div className="mt-1 flex items-center justify-between gap-2 border-t border-[var(--border)] px-1 pt-1">
            <MarkStyles onSelect={style => handleQuickHighlight(selAnchor, 'amber', '', style)} />
            <div className="flex items-center gap-3 px-1">
              {(['amber', 'sage', 'slate', 'rose'] as HighlightColor[]).map(c => (
                <button key={c} type="button" aria-label={t.reader.highlight + ' ' + c}
                  onClick={() => handleQuickHighlight(selAnchor, c)}
                  className="h-4 w-4 rounded-full transition-transform hover:scale-115"
                  style={{ backgroundColor: SWATCH_DOT[c] }} />
              ))}
            </div>
          </div>
          <div className="mt-1 flex items-center justify-between gap-1.5 border-t border-[var(--border)] px-0.5 pt-1.5 text-[11px]">
            <span className="shrink-0 whitespace-nowrap font-medium text-[var(--ink-faint)]">
              {lang === 'zh' ? '归入卡片' : 'To card'}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {CARD_FIELD_ORDER.map((field) => {
                const spec = CARD_FIELD_META[field];
                return (
                  <button
                    key={field}
                    type="button"
                    title={lang === 'zh' ? `高亮并归入「${spec.labelZh}」` : `Highlight & file to ${spec.labelEn}`}
                    onClick={() => handleQuickHighlight(selAnchor, spec.defaultColor, '', 'highlight', field)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] leading-tight text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink)]"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: spec.barVar }} aria-hidden="true" />
                    {cardFieldLabel(field, lang, true)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Inline Comment Composer */}
      {commentComposer && (
        <div
          data-floating-overlay="true"
          style={clampFloatingPosition(commentComposer.anchor.rect, 310, 206, false)}
          className="fixed z-40 w-[310px] rounded-xl border border-[var(--border)] bg-[var(--elevated)] p-3 shadow-[var(--shadow-popover)]"
        >
          <div className="mb-2">
            <MarkStyles value={commentComposer.style} onSelect={style => setCommentComposer({ ...commentComposer, style })} />
          </div>
          <textarea
            autoFocus
            maxLength={4000}
            rows={3}
            value={commentComposer.text}
            onChange={(e) => setCommentComposer({ ...commentComposer, text: e.target.value })}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleQuickHighlight(commentComposer.anchor, commentComposer.color, commentComposer.text, commentComposer.style);
              }
            }}
            placeholder={t.reader.commentPlaceholder}
            className="w-full resize-none rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-[12.5px] focus:border-[var(--accent)] focus:outline-none"
          />
          <div className="mt-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              {(['amber', 'sage', 'slate', 'rose'] as HighlightColor[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={t.reader.highlight + ' ' + c}
                  onClick={() => setCommentComposer({ ...commentComposer, color: c })}
                  className={`h-3.5 w-3.5 rounded-full ${
                    commentComposer.color === c ? 'ring-2 ring-[var(--ink)] ring-offset-1' : 'opacity-65'
                  }`}
                  style={{ backgroundColor: SWATCH_DOT[c] }}
                />
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCommentComposer(null)}
                className="rounded-md px-2.5 py-1 text-[12px] text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
              >
                {t.reader.cancel}
              </button>
              <button
                type="button"
                onClick={() =>
                  handleQuickHighlight(commentComposer.anchor, commentComposer.color, commentComposer.text, commentComposer.style)
                }
                className="rounded-md bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-[var(--accent-contrast)]"
              >
                {t.reader.saveComment}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Sentence / Selection Translation Popover */}
      {sentenceState && (
        <ReadingAside anchor={sentenceState.rect} width={400} kind="translation" onReturn={backToSentence}>
          <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--accent)]">
            <span className="inline-flex items-center gap-1.5">
              <Languages className="h-3.5 w-3.5" />
              {t.reader.pinnedLabel}
            </span>
            <button
              type="button"
              onClick={backToSentence}
              aria-label="Close"
              className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {sentenceState.loading ? (
            <div className="mt-3 flex items-center gap-2 text-[12.5px] text-[var(--ink-muted)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
              {t.reader.translating}
            </div>
          ) : sentenceState.error ? (
            <div className="mt-2.5 space-y-2">
              <p className="text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                {sentenceState.errorCode === 'LLM_NOT_CONFIGURED' ? t.reader.llmMissingHint : sentenceState.error}
              </p>
              <button type="button" disabled={savingSelection} className="mr-2 inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-xs text-[var(--accent)]"
                onClick={() => saveSelection({ ...sentenceState, word: sentenceState.sourceText })}>
                <Bookmark size={14} />{/\s/.test(sentenceState.sourceText) ? t.vocab.saveExpression : t.vocab.saveWord}
              </button>
              {sentenceState.errorCode === 'LLM_NOT_CONFIGURED' && (
                <button
                  type="button"
                  onClick={() => {
                    setSentenceState(null);
                    onOpenSettings(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-[var(--accent-contrast)]"
                >
                  <Settings className="h-3 w-3" />
                  {t.reader.openSettings}
                </button>
              )}
            </div>
          ) : (
            sentenceState.result && (
              <>
                <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--ink)]">
                  {sentenceState.result.translation}
                </p>
                {sentenceState.result.note && (
                  <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--ink-muted)]">
                    {sentenceState.result.note}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border)] pt-2.5">
                  <button type="button" disabled={savingSelection} className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-soft)] px-2 py-1 text-xs text-[var(--accent)]"
                    onClick={() => saveSelection({ ...sentenceState, word: sentenceState.sourceText }, sentenceState.result?.translation)}>
                    <Bookmark size={13} />{/\s/.test(sentenceState.sourceText) ? t.vocab.saveExpression : t.vocab.saveWord}
                  </button>
                  <span className="text-[11px] text-[var(--ink-faint)]">
                    {sentenceState.result.cached ? t.reader.cached : sentenceState.result.model}
                  </span>
                  <button
                    type="button"
                    disabled={sentenceState.isPinned}
                    onClick={handlePinSentence}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--shell-hover)]"
                  >
                    <Pin className="h-3 w-3 text-[var(--accent)]" />
                    {sentenceState.isPinned ? t.reader.pinned : t.reader.pinBelow}
                  </button>
                </div>
              </>
            )
          )}
        </ReadingAside>
      )}

      {/* Inline Figure / Table / Algorithm Hover & Click Preview */}
      {figureState && figureState.block.asset_url && (
        <ReadingAside anchor={figureState.info.rect} width={400} kind="figure" onReturn={backToSentence}
          onLeave={figureState.locked ? undefined : () => setFigureState(null)}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--accent)]">{figureState.info.label}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const src = figureState.info.sourceBlockId;
                  sourceForJump.current = { id: src, offset: figureState.info.startOffset };
                  const target = figureState.block.id;
                  setFigureState(null);
                  jumpToBlock(target, src);
                }}
                className="text-[11.5px] font-medium text-[var(--accent)] hover:underline"
              >
                {t.reader.jumpToFigure} →
              </button>
              <button
                type="button"
                onClick={backToSentence}
                aria-label="Close preview"
                className="rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--shell-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="max-h-52 overflow-auto rounded-lg border border-[var(--border)] bg-white p-2">
            <img
              src={figureState.block.asset_url}
              alt={figureState.block.caption || figureState.info.label}
              onClick={() => {
                openLightbox(figureState.block.asset_url!, figureState.block.caption || '');
                if (!figureState.locked) setFigureState(null);
              }}
              className="mx-auto block max-h-48 max-w-full cursor-zoom-in object-contain"
            />
          </div>
          {figureState.block.caption && (
            <p className={figureState.locked ? 'lede-aside-example' : 'mt-2 line-clamp-3 leading-relaxed text-[var(--ink-secondary)]'}>
              {figureState.block.caption}
            </p>
          )}
        </ReadingAside>
      )}

      {/* Inline Citation Hover / Click Preview */}
      {citationState && (
        <ReadingAside anchor={citationState.info.rect} width={380} kind="citation" onReturn={backToSentence}
          onLeave={citationState.locked ? undefined : () => setCitationState(null)}>
          <div className="max-h-48 space-y-2.5 overflow-y-auto">
            {citationState.entries.map((entry) => (
              <div key={entry.key} className="space-y-1">
                <p className="m-0 leading-relaxed text-[var(--ink-secondary)]">
                  <span className="mr-1.5 font-semibold text-[var(--accent)]">[{entry.key}]</span>
                  {entry.text}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const src = citationState.info.sourceBlockId;
                    sourceForJump.current = { id: src, offset: citationState.info.startOffset };
                    setCitationState(null);
                    jumpToBlock(entry.block_id, src);
                  }}
                  className="text-[11.5px] font-medium text-[var(--accent)] hover:underline"
                >
                  {t.reader.jumpToRef} →
                </button>
              </div>
            ))}
          </div>
        </ReadingAside>
      )}

      {/* Interactive zoomable & pannable figure lightbox */}
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.caption || t.reader.zoomFigure}
          onClick={() => setLightbox(null)}
          ref={figureRef}
          className="lede-lightbox fixed inset-0 z-50 flex flex-col items-center justify-center bg-[var(--backdrop)] p-6 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-dialog)]"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--shell)] px-4 py-2 text-[12px] text-[var(--ink-secondary)]">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setLightboxZoom((z) => Math.max(0.75, Number((z - 0.25).toFixed(2))))}
                  aria-label="Zoom out"
                  className="rounded-md p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[44px] text-center tabular-nums font-medium text-[var(--ink)]">
                  {Math.round(lightboxZoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setLightboxZoom((z) => Math.min(3.5, Number((z + 0.25).toFixed(2))))}
                  aria-label="Zoom in"
                  className="rounded-md p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                {lightboxZoom !== 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxZoom(1);
                      setLightboxPan({ x: 0, y: 0 });
                    }}
                    title="Reset zoom"
                    className="ml-1 rounded-md p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                aria-label="Close zoom"
                className="rounded-lg p-1 text-[var(--ink-secondary)] hover:bg-[var(--shell-hover)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div
              onPointerDown={(e) => {
                if (lightboxZoom <= 1) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                lightboxDragRef.current = {
                  x: e.clientX,
                  y: e.clientY,
                  panX: lightboxPan.x,
                  panY: lightboxPan.y,
                };
              }}
              onPointerMove={(e) => {
                const st = lightboxDragRef.current;
                if (!st) return;
                setLightboxPan({
                  x: st.panX + (e.clientX - st.x),
                  y: st.panY + (e.clientY - st.y),
                });
              }}
              onPointerUp={() => {
                lightboxDragRef.current = null;
              }}
              className={`flex min-h-[260px] flex-1 items-center justify-center overflow-hidden p-5 select-none ${
                lightboxZoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
              }`}
              onDoubleClick={() => {
                setLightboxZoom((z) => {
                  const next = z > 1 ? 1 : 2;
                  if (next === 1) setLightboxPan({ x: 0, y: 0 });
                  return next;
                });
              }}
            >
              <img
                src={lightbox.url}
                alt={lightbox.caption}
                draggable={false}
                style={{
                  transform: `translate3d(${lightboxPan.x}px, ${lightboxPan.y}px, 0) scale(${lightboxZoom})`,
                  transition: lightboxDragRef.current ? 'none' : 'transform 120ms ease-out',
                }}
                className="mx-auto block max-h-[68vh] max-w-full rounded-xl bg-white p-2.5 shadow-[var(--shadow-sm)]"
              />
            </div>
            {lightbox.caption && (
              <p className="mx-auto max-w-3xl border-t border-[var(--border)] px-5 py-3 text-center text-[12.5px] leading-relaxed text-[var(--ink-secondary)]">
                {lightbox.caption}
              </p>
            )}
          </div>
        </div>
      )}

      <PaperMetaDrawer
        paper={metaDrawerOpen ? paper : null}
        collections={collections}
        onClose={() => setMetaDrawerOpen(false)}
        onUpdated={(upd) => {
          setPaper(upd);
          setOneLinerDraft(upd.one_liner || '');
          onTitleLoaded?.(upd.title);
        }}
        onDeleted={() => (onPaperDeleted ? onPaperDeleted() : onBack())}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        onRestoreGuide={() => {
          localStorage.removeItem('lede.readerGuideDismissed');
          setReaderGuideOpen(true);
          setFocusMode(false);
          requestAnimationFrame(() => scrollRef.current?.querySelector('.lede-reading-hint')?.scrollIntoView({ block: 'nearest' }));
        }}
      />

      <ModalDialog
        open={extractedModal.open}
        onClose={() => setExtractedModal({ open: false, text: '' })}
        title={t.reader.extractedTextTitle}
        size="wide"
      >
        <pre
          className="max-h-[64vh] overflow-auto whitespace-pre-wrap rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-[12.5px] leading-relaxed text-[var(--ink-secondary)]"
          style={{ fontFamily: 'var(--font-mono)' }}
        >
          {extractedModal.text}
        </pre>
      </ModalDialog>
    </div>
  );
}
