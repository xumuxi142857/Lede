import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client';
import type { LangId, ModelStatus, ThemeId } from './api/types';
import { SettingsModal } from './components/modals/SettingsModal';
import { getMessages, I18nContext } from './i18n';
import { LibraryPage } from './pages/LibraryPage';
import { ReaderPage } from './pages/ReaderPage';
import { VocabPage } from './pages/VocabPage';

type Route =
  | { view: 'library' }
  | { view: 'vocab' }
  | { view: 'reader'; paperId: string; blockId: string | null };

function parseRoute(): Route {
  const path = window.location.pathname;
  if (path === '/vocab') return { view: 'vocab' };
  const m = path.match(/^\/papers\/([^/]+)$/);
  if (m) {
    const qs = new URLSearchParams(window.location.search);
    return { view: 'reader', paperId: decodeURIComponent(m[1]), blockId: qs.get('block') };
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
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Conditionally load popover polyfill only on browsers lacking native Popover API.
  useEffect(() => {
    if (!Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover')) {
      import('@oddbird/popover-polyfill').catch(() => {});
    }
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

  const navigate = useCallback((url: string) => {
    window.history.pushState(null, '', url);
    setRoute(parseRoute());
  }, []);

  const setLang = useCallback((next: LangId) => {
    setLangState(next);
    api.updateSettings({ language: next }).catch(() => {});
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    api.updateSettings({ theme: next }).catch(() => {});
  }, []);

  const messages = getMessages(lang);

  return (
    <I18nContext.Provider value={{ lang, t: messages, setLang }}>
      {route.view === 'library' && (
        <LibraryPage
          onOpenPaper={(id) => navigate(`/papers/${encodeURIComponent(id)}`)}
          onOpenVocab={() => navigate('/vocab')}
          onOpenSettings={() => {
            setFocusApiKey(false);
            setSettingsOpen(true);
          }}
          modelStatus={modelStatus}
          refreshSignal={refreshSignal}
          theme={theme}
          onThemeChange={setTheme}
        />
      )}
      {route.view === 'vocab' && (
        <VocabPage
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
          theme={theme}
          onThemeChange={setTheme}
          onBack={() => navigate('/')}
          onOpenVocab={() => navigate('/vocab')}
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
        onRestored={() => {
          setRefreshSignal((n) => n + 1);
          navigate('/');
        }}
      />
    </I18nContext.Provider>
  );
}
