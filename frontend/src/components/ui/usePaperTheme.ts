import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ThemeId } from '../../api/types';
import {
  PAPER_COLORS, minimumTail, paletteVariables, parseCustomColors, toneMode, validTheme, type PaperColors,
} from './paperPalette';

const THEME_KEY = 'lede.theme';
const CUSTOM_KEY = 'lede.customPaper';
const CUSTOM_EVENT = 'lede:custom-paper';

function stored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function saveCustomPaper(colors: PaperColors) {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(colors));
    // The writing window does not receive a native 'storage' event.
    window.dispatchEvent(new Event(CUSTOM_EVENT));
    return true;
  } catch {
    return false;
  }
}

function subscribe(update: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === CUSTOM_KEY) update();
  };
  window.addEventListener(CUSTOM_EVENT, update);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CUSTOM_EVENT, update);
    window.removeEventListener('storage', onStorage);
  };
}

export function useCustomPaper() {
  const raw = useSyncExternalStore(subscribe, () => stored(CUSTOM_KEY), () => null);
  return useMemo(() => parseCustomColors(raw), [raw]);
}

export function usePaperTheme() {
  const [selected, setTheme] = useState<ThemeId>(() => validTheme(stored(THEME_KEY)));
  const custom = useCustomPaper();
  const theme = selected === 'custom' && !custom ? 'editorial' : selected;
  const colors = theme === 'custom' ? custom! : PAPER_COLORS[theme];

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.toneMode = toneMode(colors);
    const vars: Record<string, string> = ['editorial', 'sepia', 'mist', 'graphite'].includes(theme) ? {} : paletteVariables(colors);
    if (theme === 'custom') vars['--tone-tail-min'] = minimumTail(vars['--ink-anchor'], colors.paper) + '%';
    for (const [name, color] of Object.entries(vars)) root.style.setProperty(name, color);
    try {
      localStorage.setItem(THEME_KEY, theme);
      localStorage.setItem('lede.toneMode', root.dataset.toneMode);
    } catch { /* Display the selection even when persistent storage is unavailable. */ }
    return () => {
      for (const name of Object.keys(vars)) root.style.removeProperty(name);
    };
  }, [colors, theme]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === THEME_KEY) setTheme(validTheme(stored(THEME_KEY)));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  return [theme, setTheme] as const;
}
