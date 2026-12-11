import { createContext, useContext } from 'react';
import type { LangId } from '../api/types';
import { en } from './en';
import { zh, type Messages } from './zh';

interface I18nContextValue {
  lang: LangId;
  t: Messages;
  setLang: (next: LangId) => void;
}

export const I18nContext = createContext<I18nContextValue>({
  lang: 'zh',
  t: zh,
  setLang: () => {},
});

export function getMessages(lang: LangId): Messages {
  return lang === 'en' ? en : zh;
}

export function useI18n() {
  return useContext(I18nContext);
}
