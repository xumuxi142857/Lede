import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { api } from './api/client';
import type { LangId, ModelStatus, ThemeId } from './api/types';
import { UpdateProvider } from './components/updates/UpdateNotices';
import { paperReadyForCloud, refreshCloud, startCloud } from './api/cloud';
import { refreshSync, startSync } from './api/sync';
import { SettingsModal } from './components/modals/SettingsModal';
import { TabBar, type WorkspaceTab } from './components/ui/TabBar';
import { usePaperTheme } from './components/ui/usePaperTheme';
import { getMessages, I18nContext } from './i18n';
import { LibraryPage, type OpenPaperOptions } from './pages/LibraryPage';
import { ReaderPage } from './pages/ReaderPage';
import { VocabPage } from './pages/VocabPage';

declare global {
  interface Window {
    pywebview?: {
      api?: {
        open_external?: (url: string) => Promise<unknown> | unknown;
        save_download?: (url: string, suggestedName?: string) => Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
      };
    };
  }
}

const DISMISSED_LLM_GUIDE_KEY = 'lede.dismissedLlmGuide';
const MAX_OPEN_PAPER_TABS = 6;

function parseInitialLocation(): { tabs: WorkspaceTab[]; activeId: string } {
  const path = window.location.pathname;
  const qs = new URLSearchParams(window.location.search);
  if (path === '/vocab') {
    return {
      tabs: [{ id: 'vocab', kind: 'vocab', paperId: qs.get('paper') }],
      activeId: 'vocab',
    };
  }
  const m = path.match(/^\/papers\/([^/]+)$/);
  if (m) {
    const paperId = decodeURIComponent(m[1]);
    const rawPanel = qs.get('panel');
    const panel = rawPanel === 'card' || rawPanel === 'note' || rawPanel === 'highlights' ? rawPanel : null;
    const id = `paper:${paperId}`;
    return {
      tabs: [
        {
          id,
          kind: 'paper',
          paperId,
          title: '',
          blockId: qs.get('block'),
          panel,
          openPdf: qs.get('pdf') === '1',
          navSeq: 1,
        },
      ],
      activeId: id,
    };
  }
  return { tabs: [], activeId: 'home' };
}

function buildUrlForTab(tab: WorkspaceTab | null): string {
  if (!tab) return '/';
  if (tab.kind === 'vocab') {
    return tab.paperId ? `/vocab?paper=${encodeURIComponent(tab.paperId)}` : '/vocab';
  }
  const qs = new URLSearchParams();
  if (tab.blockId) qs.set('block', tab.blockId);
  if (tab.panel) qs.set('panel', tab.panel);
  if (tab.openPdf) qs.set('pdf', '1');
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return `/papers/${encodeURIComponent(tab.paperId)}${suffix}`;
}

export function App() {
  const [initial] = useState(parseInitialLocation);
  const [tabs, setTabs] = useState<WorkspaceTab[]>(initial.tabs);
  const [activeTabId, setActiveTabId] = useState<string>(initial.activeId);

  const [lang, setLangState] = useState<LangId>(() =>
    localStorage.getItem('lede.lang') === 'en' ? 'en' : 'zh',
  );
  const [theme, setThemeState] = usePaperTheme();
  const [focusCloud, setFocusCloud] = useState(false);
  const [focusSync, setFocusSync] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusApiKey, setFocusApiKey] = useState(false);
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [llmConfigured, setLlmConfigured] = useState<boolean>(true);
  const [llmGuideDismissed, setLlmGuideDismissed] = useState(
    () => localStorage.getItem(DISMISSED_LLM_GUIDE_KEY) === '1',
  );
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [libraryGeneration, setLibraryGeneration] = useState(0);
  const [readyToast, setReadyToast] = useState<{ paperId: string; title: string } | null>(null);

  useEffect(() => {
    const stop = startSync();
    const stopCloud = startCloud();
    const openCloud = () => { setFocusApiKey(false); setFocusCloud(true); setSettingsOpen(true); };
    window.addEventListener('lede-cloud-open', openCloud);
    const refresh = () => setRefreshSignal(n => n + 1);
    const open = () => { setFocusApiKey(false); setFocusSync(true); setSettingsOpen(true); };
    window.addEventListener('lede-sync-applied', refresh);
    window.addEventListener('lede-sync-open', open);
    return () => {
      stop();
      stopCloud();
      window.removeEventListener('lede-cloud-open', openCloud);
      window.removeEventListener('lede-sync-applied', refresh);
      window.removeEventListener('lede-sync-open', open);
    };
  }, []);

  // Conditionally load popover polyfill only on browsers lacking native Popover API.
  useEffect(() => {
    if (!Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover')) {
      import('@oddbird/popover-polyfill').catch(() => {});
    }
  }, []);

  // Route downloads and target="_blank" links through the pywebview native bridge when embedded.
  useEffect(() => {
    const onDocumentClick = async (e: MouseEvent) => {
      const bridge = window.pywebview?.api;
      if (!bridge) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.href;
      if (!href) return;
      if (anchor.hasAttribute('download') && bridge.save_download && anchor.origin === location.origin && anchor.pathname.startsWith('/api/')) {
        e.preventDefault();
        try {
          const result = await bridge.save_download(href, anchor.getAttribute('download') || '');
          if (!result.ok && !result.cancelled) throw new Error(result.error || '');
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          window.alert((lang === 'zh' ? '导出失败，请检查保存目录和磁盘空间。' : 'Could not export. Check the destination and available disk space.') + '\n' + message);
        }
        return;
      }
      if (
        anchor.target === '_blank' &&
        (href.startsWith('http://') || href.startsWith('https://')) &&
        bridge.open_external
      ) {
        e.preventDefault();
        void bridge.open_external(href);
      }
    };
    document.addEventListener('click', onDocumentClick, true);
    return () => document.removeEventListener('click', onDocumentClick, true);
  }, [lang]);

  useEffect(() => {
    document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
    localStorage.setItem('lede.lang', lang);
  }, [lang]);

  const syncSettingsStatus = useCallback(() => {
    api
      .getSettings()
      .then((s) => {
        setModelStatus(s.model_status);
        const active = s.providers.find((p) => p.id === s.active_provider);
        setLlmConfigured(Boolean(active?.configured));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    syncSettingsStatus();
  }, [syncSettingsStatus]);

  const pushUrl = useCallback((url: string) => {
    if (`${window.location.pathname}${window.location.search}` !== url) {
      window.history.pushState(null, '', url);
    }
  }, []);

  const selectTab = useCallback(
    (id: string) => {
      setActiveTabId(id);
      if (id === 'home') {
        pushUrl('/');
        setRefreshSignal((n) => n + 1);
      } else {
        const found = tabs.find((tb) => tb.id === id) ?? null;
        pushUrl(buildUrlForTab(found));
      }
    },
    [pushUrl, tabs],
  );

  const openPaper = useCallback(
    (paperId: string, opts?: OpenPaperOptions) => {
      const id = `paper:${paperId}`;
      const blockId = opts?.blockId ?? null;
      const panel = opts?.panel ?? null;
      const openPdf = Boolean(opts?.openPdf);

      setTabs((prev) => {
        const idx = prev.findIndex((tb) => tb.id === id);
        if (idx >= 0) {
          const cur = prev[idx];
          if (cur.kind !== 'paper') return prev;
          const updated: WorkspaceTab = {
            ...cur,
            title: opts?.title || cur.title,
            vocabId: opts?.vocabId,
            blockId,
            panel,
            openPdf,
            navSeq: cur.navSeq + 1,
          };
          const next = [...prev];
          next[idx] = updated;
          return next;
        }
        const created: WorkspaceTab = {
          id,
          kind: 'paper',
          paperId,
          title: opts?.title || '',
          vocabId: opts?.vocabId,
          blockId,
          panel,
          openPdf,
          navSeq: 1,
        };
        const paperTabs = prev.filter((tb) => tb.kind === 'paper');
        let trimmed = prev;
        if (paperTabs.length >= MAX_OPEN_PAPER_TABS) {
          const evict = paperTabs.find((tb) => tb.id !== activeTabId) ?? paperTabs[0];
          if (evict) trimmed = prev.filter((tb) => tb.id !== evict.id);
        }
        return [...trimmed, created];
      });
      setActiveTabId(id);
      const qs = new URLSearchParams();
      if (blockId) qs.set('block', blockId);
      if (panel) qs.set('panel', panel);
      if (openPdf) qs.set('pdf', '1');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      pushUrl(`/papers/${encodeURIComponent(paperId)}${suffix}`);
    },
    [activeTabId, pushUrl],
  );

  const openVocab = useCallback(
    (paperId?: string, vocabId?: string) => {
      const nextPaperId = paperId ?? null;
      setTabs((prev) => {
        const exists = prev.some((tb) => tb.id === 'vocab');
        if (exists) {
          return prev.map((tb) => (tb.kind === 'vocab' ? {
            ...tb, paperId: nextPaperId, vocabId, navSeq: (tb.navSeq ?? 0) + 1,
          } : tb));
        }
        return [...prev, { id: 'vocab', kind: 'vocab', paperId: nextPaperId, vocabId }];
      });
      setActiveTabId('vocab');
      pushUrl(nextPaperId ? `/vocab?paper=${encodeURIComponent(nextPaperId)}` : '/vocab');
    },
    [pushUrl],
  );

  const closeTab = useCallback(
    (id: string) => {
      if (id === 'home') return;
      setTabs((prev) => {
        const idx = prev.findIndex((tb) => tb.id === id);
        if (idx < 0) return prev;
        const next = prev.filter((tb) => tb.id !== id);
        if (activeTabId === id) {
          const fallback = next[idx] ?? next[idx - 1] ?? null;
          const nextActive = fallback ? fallback.id : 'home';
          setActiveTabId(nextActive);
          pushUrl(buildUrlForTab(fallback));
          if (nextActive === 'home') setRefreshSignal((n) => n + 1);
        }
        return next;
      });
    },
    [activeTabId, pushUrl],
  );

  const handlePaperTitle = useCallback((paperId: string, title: string) => {
    if (!title) return;
    const id = `paper:${paperId}`;
    setTabs((prev) =>
      prev.map((tb) => (tb.id === id && tb.kind === 'paper' && tb.title !== title ? { ...tb, title } : tb)),
    );
  }, []);

  const handlePaperDeleted = useCallback(
    (paperId: string) => {
      closeTab(`paper:${paperId}`);
      setRefreshSignal((n) => n + 1);
    },
    [closeTab],
  );

  // Sync browser back/forward button cleanly with tab model.
  useEffect(() => {
    const onPop = () => {
      const parsed = parseInitialLocation();
      if (parsed.activeId === 'home') {
        setActiveTabId('home');
        setRefreshSignal((n) => n + 1);
        return;
      }
      const target = parsed.tabs[0];
      if (!target) {
        setActiveTabId('home');
        return;
      }
      setTabs((prev) => {
        if (!prev.some((tb) => tb.id === target.id)) return [...prev, target];
        return prev.map((tab) => {
          if (tab.id !== target.id) return tab;
          return target.kind === 'paper' && tab.kind === 'paper'
            ? { ...target, title: tab.title, navSeq: tab.navSeq + 1 }
            : target;
        });
      });
      setActiveTabId(target.id);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Desktop-friendly tab shortcuts: Ctrl+W closes active tab, Ctrl+Tab cycles tabs.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (settingsOpen || document.querySelector('dialog[open]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'w') {
        if (activeTabId !== 'home') {
          e.preventDefault();
          closeTab(activeTabId);
        }
        return;
      }
      if (e.ctrlKey && !e.altKey && e.key === 'Tab' && tabs.length > 0) {
        e.preventDefault();
        const order = ['home', ...tabs.map((tb) => tb.id)];
        const curIdx = Math.max(0, order.indexOf(activeTabId));
        const delta = e.shiftKey ? -1 : 1;
        const nextId = order[(curIdx + delta + order.length) % order.length];
        selectTab(nextId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTabId, closeTab, selectTab, settingsOpen, tabs]);

  // Auto-dismiss background parse completion toast after 6s.
  useEffect(() => {
    if (!readyToast) return;
    const timer = window.setTimeout(() => setReadyToast(null), 6500);
    return () => window.clearTimeout(timer);
  }, [readyToast]);

  const dismissLlmGuide = useCallback(() => {
    setLlmGuideDismissed(true);
    localStorage.setItem(DISMISSED_LLM_GUIDE_KEY, '1');
  }, []);

  const setLang = useCallback((next: LangId) => {
    setLangState(next);
    api.updateSettings({ language: next }).catch(() => {});
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    api.updateSettings({ theme: next }).catch(() => {});
  }, []);

  const showLlmGuide = !llmConfigured && !llmGuideDismissed;

  const messages = getMessages(lang);

  return (
    <I18nContext.Provider value={{ lang, t: messages, setLang }}>
      <UpdateProvider libraryActive={activeTabId === 'home' && !settingsOpen}>
      <div className="flex h-full flex-col overflow-hidden bg-[var(--surface)]">
        <TabBar tabs={tabs} activeTabId={activeTabId} onSelect={selectTab} onClose={closeTab} />

        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div className={activeTabId === 'home' ? 'h-full' : 'hidden'}>
            <LibraryPage
              key={libraryGeneration}
              isActive={activeTabId === 'home'}
              onOpenPaper={openPaper}
              onOpenVocab={openVocab}
              onOpenSettings={(focusKey = false) => {
                setFocusApiKey(focusKey);
                setSettingsOpen(true);
              }}
              onPaperDeleted={handlePaperDeleted}
              onBackgroundPaperReady={(paperId, title) => {
                paperReadyForCloud();
                if (activeTabId !== 'home') {
                  setReadyToast({ paperId, title });
                }
              }}
              showLlmGuide={showLlmGuide}
              onDismissLlmGuide={dismissLlmGuide}
              modelStatus={modelStatus}
              refreshSignal={refreshSignal}
              theme={theme}
              onThemeChange={setTheme}
            />
          </div>

          {tabs.map((tab) => {
            const visible = activeTabId === tab.id;
            if (tab.kind === 'vocab') {
              const fromPaper = tabs.find(t => t.id === 'paper:' + tab.paperId);
              return (
                <div key={tab.id} className={visible ? 'h-full' : 'hidden'}>
                  <VocabPage
                    isActive={visible}
                    initialPaperId={tab.paperId}
                    initialVocabId={tab.vocabId}
                    navSeq={tab.navSeq}
                    backToPaper={Boolean(fromPaper)}
                    onBack={() => selectTab(fromPaper?.id ?? 'home')}
                    onJumpToPaper={(paperId, blockId, vocabId) =>
                      openPaper(paperId, { blockId, vocabId })
                    }
                  />
                </div>
              );
            }
            return (
              <div key={tab.id} className={visible ? 'h-full' : 'hidden'}>
                <ReaderPage
                  paperId={tab.paperId}
                  isActive={visible}
                  initialBlockId={tab.blockId}
                  initialVocabId={tab.vocabId}
                  initialPanel={tab.panel}
                  initialPdfOpen={tab.openPdf}
                  navSeq={tab.navSeq}
                  theme={theme}
                  onThemeChange={setTheme}
                  onBack={() => selectTab('home')}
                  onOpenVocab={(id) => openVocab(tab.paperId, id)}
                  onOpenSettings={(focusKey = false) => {
                    setFocusApiKey(focusKey);
                    setSettingsOpen(true);
                  }}
                  onTitleLoaded={(title) => handlePaperTitle(tab.paperId, title)}
                  onPaperDeleted={() => handlePaperDeleted(tab.paperId)}
                  showLlmGuide={showLlmGuide}
                />
              </div>
            );
          })}
        </div>
      </div>

      {readyToast && (
        <div className="fixed right-5 bottom-5 z-50 flex items-center gap-2.5 rounded-xl border border-[var(--border-strong)] bg-[var(--elevated)] px-3.5 py-2.5 text-[12.5px] text-[var(--ink)] shadow-[var(--shadow-popover)]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <span className="max-w-[260px] truncate">
            {messages.library.parseDoneToast}: {readyToast.title}
          </span>
          <button
            type="button"
            onClick={() => {
              const target = readyToast;
              setReadyToast(null);
              openPaper(target.paperId, { title: target.title });
            }}
            className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)]"
          >
            {messages.library.openNow}
          </button>
          <button
            type="button"
            onClick={() => setReadyToast(null)}
            aria-label="Dismiss"
            className="rounded p-0.5 text-[var(--ink-faint)] hover:text-[var(--ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => {
          setFocusCloud(false);
          setFocusSync(false);
          setSettingsOpen(false);
          syncSettingsStatus();
        }}
        focusCloud={focusCloud}
        focusSync={focusSync}
        focusApiKey={focusApiKey}
        theme={theme}
        onThemeChange={setTheme}
        onModelStatusChange={setModelStatus}
        onRestored={() => {
          void refreshSync().catch(() => {});
          void refreshCloud().catch(() => {});
          setLibraryGeneration((n) => n + 1);
          setReadyToast(null);
          setTabs([]);
          setActiveTabId('home');
          window.history.replaceState(null, '', '/');
          setRefreshSignal((n) => n + 1);
          syncSettingsStatus();
        }}
      />
      </UpdateProvider>
    </I18nContext.Provider>
  );
}
