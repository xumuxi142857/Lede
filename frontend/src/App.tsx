import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import type { LangId, ModelStatus, ThemeId, UpdateCheckResult } from './api/types';
import { SettingsModal } from './components/modals/SettingsModal';
import { getMessages, I18nContext } from './i18n';
import { LibraryPage, type OpenPaperOptions } from './pages/LibraryPage';
import { ReaderPage } from './pages/ReaderPage';
import { VocabPage } from './pages/VocabPage';

declare global {
  interface Window {
    pywebview?: {
      api?: {
        open_external?: (url: string) => Promise<unknown> | unknown;
        save_download?: (url: string, suggestedName?: string) => Promise<unknown> | unknown;
      };
    };
  }
}

type Route =
  | { view: 'library' }
  | { view: 'vocab'; paperId: string | null }
  | {
      view: 'reader';
      paperId: string;
      blockId: string | null;
      panel: 'note' | 'highlights' | null;
      openPdf: boolean;
    };

const DISMISSED_UPDATE_KEY = 'lede.dismissedUpdate';

function parseRoute(): Route {
  const path = window.location.pathname;
  const qs = new URLSearchParams(window.location.search);
  if (path === '/vocab') {
    return { view: 'vocab', paperId: qs.get('paper') };
  }
  const m = path.match(/^\/papers\/([^/]+)$/);
  if (m) {
    const rawPanel = qs.get('panel');
    const panel = rawPanel === 'note' || rawPanel === 'highlights' ? rawPanel : null;
    return {
      view: 'reader',
      paperId: decodeURIComponent(m[1]),
      blockId: qs.get('block'),
      panel,
      openPdf: qs.get('pdf') === '1',
    };
  }
  return { view: 'library' };
}

export function App() {
  const [route, setRoute] = useState<Route>(parseRoute);
  const [lang, setLangState] = useState<LangId>(() =>
    localStorage.getItem('lede.lang') === 'en' ? 'en' : 'zh',
  );
  const [theme, setThemeState] = useState<ThemeId>(() => {
    const saved = localStorage.getItem('lede.theme');
    return saved === 'sepia' || saved === 'mist' || saved === 'graphite' ? saved : 'editorial';
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusApiKey, setFocusApiKey] = useState(false);
  const [modelStatus, setModelStatus] = useState<ModelStatus | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState(() => localStorage.getItem(DISMISSED_UPDATE_KEY) || '');
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Conditionally load popover polyfill only on browsers lacking native Popover API.
  useEffect(() => {
    if (!Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover')) {
      import('@oddbird/popover-polyfill').catch(() => {});
    }
  }, []);

  // Route downloads and target="_blank" links through the pywebview native bridge when embedded.
  useEffect(() => {
    const onDocumentClick = (e: MouseEvent) => {
      const bridge = window.pywebview?.api;
      if (!bridge) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const href = anchor.href;
      if (!href) return;
      if (anchor.hasAttribute('download') && bridge.save_download) {
        e.preventDefault();
        void bridge.save_download(href, anchor.getAttribute('download') || '');
        return;
      }
      if (anchor.target === '_blank' && (href.startsWith('http://') || href.startsWith('https://')) && bridge.open_external) {
        e.preventDefault();
        void bridge.open_external(href);
      }
    };
    document.addEventListener('click', onDocumentClick, true);
    return () => document.removeEventListener('click', onDocumentClick, true);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('lede.theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
    localStorage.setItem('lede.lang', lang);
  }, [lang]);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    api.getModelStatus().then(setModelStatus).catch(() => {});
  }, []);

  // Quiet cached release check shortly after mount; fails silently offline.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      api
        .checkUpdate(false)
        .then((res) => {
          if (res.ok) setUpdateInfo(res);
        })
        .catch(() => {});
    }, 2200);
    return () => window.clearTimeout(timer);
  }, []);

  const navigate = useCallback((url: string) => {
    window.history.pushState(null, '', url);
    setRoute(parseRoute());
  }, []);

  const openPaper = useCallback(
    (id: string, opts?: OpenPaperOptions) => {
      const qs = new URLSearchParams();
      if (opts?.panel) qs.set('panel', opts.panel);
      if (opts?.openPdf) qs.set('pdf', '1');
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      navigate(`/papers/${encodeURIComponent(id)}${suffix}`);
    },
    [navigate],
  );

  const openVocab = useCallback(
    (paperId?: string) => {
      const suffix = paperId ? `?paper=${encodeURIComponent(paperId)}` : '';
      navigate(`/vocab${suffix}`);
    },
    [navigate],
  );

  const dismissUpdate = useCallback((version: string) => {
    setDismissedVersion(version);
    localStorage.setItem(DISMISSED_UPDATE_KEY, version);
  }, []);

  const setLang = useCallback((next: LangId) => {
    setLangState(next);
    api.updateSettings({ language: next }).catch(() => {});
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    api.updateSettings({ theme: next }).catch(() => {});
  }, []);

  const visibleUpdate =
    updateInfo?.ok && updateInfo.has_update && updateInfo.latest_version !== dismissedVersion ? updateInfo : null;

  const messages = getMessages(lang);

  return (
    <I18nContext.Provider value={{ lang, t: messages, setLang }}>
      {route.view === 'library' && (
        <LibraryPage
          onOpenPaper={openPaper}
          onOpenVocab={openVocab}
          onOpenSettings={() => {
            setFocusApiKey(false);
            setSettingsOpen(true);
          }}
          modelStatus={modelStatus}
          updateInfo={visibleUpdate}
          onDismissUpdate={dismissUpdate}
          refreshSignal={refreshSignal}
          theme={theme}
          onThemeChange={setTheme}
        />
      )}
      {route.view === 'vocab' && (
        <VocabPage
          initialPaperId={route.paperId}
          onBack={() => navigate('/')}
          onJumpToPaper={(paperId, blockId, vocabId) =>
            navigate(
              `/papers/${encodeURIComponent(paperId)}?block=${encodeURIComponent(blockId)}&vocab=${encodeURIComponent(vocabId)}`,
            )
          }
        />
      )}
      {route.view === 'reader' && (
        <ReaderPage
          paperId={route.paperId}
          initialBlockId={route.blockId}
          initialPanel={route.panel}
          initialPdfOpen={route.openPdf}
          theme={theme}
          onThemeChange={setTheme}
          onBack={() => navigate('/')}
          onOpenVocab={() => openVocab()}
          onOpenSettings={(focusKey = false) => {
            setFocusApiKey(focusKey);
            setSettingsOpen(true);
          }}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        focusApiKey={focusApiKey}
        theme={theme}
        onThemeChange={setTheme}
        onModelStatusChange={setModelStatus}
        updateInfo={updateInfo}
        onUpdateInfoChange={(next) => {
          setUpdateInfo(next);
          if (next.ok && next.has_update) {
            setDismissedVersion('');
            localStorage.removeItem(DISMISSED_UPDATE_KEY);
          }
        }}
        onRestored={() => {
          setRefreshSignal((n) => n + 1);
          navigate('/');
        }}
      />
    </I18nContext.Provider>
  );
}
