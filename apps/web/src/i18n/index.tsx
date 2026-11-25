import { ConfirmationError, DomainError, ValidationError, applyTerms } from '@crab/core';
import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from 'react';
import { en } from './en';
import { type MessageKey, uk } from './uk';
export type { MessageKey };

export type Locale = 'uk' | 'en';
const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { uk, en };

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Translate;
}

const I18nContext = createContext<I18nValue | null>(null);

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const template = applyTerms(DICTIONARIES[locale][key], locale);
  if (!params) return template;
  return template
    .replace(
      /\{(\w+)\|([^|}]*)\|([^|}]*)\|([^|}]*)\}/g,
      (match, name: string, ...forms: string[]) =>
        name in params ? (forms[pluralIndex(locale, Number(params[name]))] ?? match) : match,
    )
    .replace(/\{(\w+)\}/g, (match, name: string) =>
      name in params ? String(params[name]) : match,
    );
}

/** Форма множини: 0 — «один», 1 — «кілька», 2 — «багато» (`{n|учасник|учасники|учасників}`). */
export function pluralIndex(locale: Locale, n: number): 0 | 1 | 2 {
  const abs = Math.abs(Math.trunc(n));
  if (locale === 'en') return abs === 1 ? 0 : 2;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 === 1 && mod100 !== 11) return 0;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 1;
  return 2;
}

export function I18nProvider({
  children,
  initialLocale = 'uk',
}: {
  children: ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const saved = typeof localStorage === 'undefined' ? null : localStorage.getItem('crab.locale');
    return saved === 'en' || saved === 'uk' ? saved : initialLocale;
  });
  const setLocale = useCallback((next: Locale) => {
    localStorage.setItem('crab.locale', next);
    document.documentElement.lang = next;
    setLocaleState(next);
  }, []);
  const value = useMemo<I18nValue>(
    () => ({ locale, setLocale, t: (key, params) => translate(locale, key, params) }),
    [locale, setLocale],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n outside I18nProvider');
  return value;
}

/** Людське повідомлення для доменної помилки (сервіси/адаптер кидають DomainError). */
export function errorMessage(t: Translate, error: unknown): string {
  if (error instanceof ValidationError) {
    const key = `error.${error.reason}` as MessageKey;
    return key in uk ? t(key) : t('error.invalid');
  }
  if (error instanceof DomainError) {
    switch (error.code) {
      case 'NOT_FOUND':
        return t('error.notFound');
      case 'FORBIDDEN':
        return t('error.forbidden');
      case 'CONFLICT':
        return t('error.conflict');
      case 'FX_RATE_MISSING':
        return t('error.fxMissing');
      case 'UNDO_EXPIRED':
        return t('error.undoExpired');
      case 'UNDO_CONFLICT':
        return t('error.undoConflict');
      case 'CONFIRMATION':
        if (error instanceof ConfirmationError) {
          const key = `error.confirm.${error.reason}` as MessageKey;
          return t(key);
        }
        return t('error.confirm.invalid');
    }
  }
  return t('error.generic');
}
