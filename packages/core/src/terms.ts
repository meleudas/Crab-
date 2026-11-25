/**
 * Користувацькі терміни продукту — єдине місце, де їх змінювати (web-словники й тексти бота
 * підставляють їх через `{@ключ}` / `TERMS.uk.*`).
 *
 * «Простір» спільного обліку (у коді — household) користувачам називаємо «бюджет»:
 * «Мій бюджет», «Перемкнути бюджет», «Запросити до бюджету». Щоб не було двозначності,
 * місячні ліміти витрат за категоріями (у коді — budgets) називаємо «ліміти».
 */
export const PRODUCT_NAME = 'Crabs';

export const TERMS = {
  uk: {
    product: PRODUCT_NAME,
    space: 'бюджет',
    Space: 'Бюджет',
    'space.gen': 'бюджету',
    'space.loc': 'бюджеті',
    'space.pl': 'бюджети',
    limit: 'ліміт',
    Limit: 'Ліміт',
    limits: 'ліміти',
    Limits: 'Ліміти',
    'limits.gen': 'лімітів',
    'Limits.gen': 'Лімітів',
    'limits.ins': 'лімітами',
    'limits.loc': 'лімітах',
  },
  en: {
    product: PRODUCT_NAME,
    space: 'budget',
    Space: 'Budget',
    'space.gen': 'budget',
    'space.loc': 'budget',
    'space.pl': 'budgets',
    limit: 'limit',
    Limit: 'Limit',
    limits: 'limits',
    Limits: 'Limits',
    'limits.gen': 'limits',
    'Limits.gen': 'Limits',
    'limits.ins': 'limits',
    'limits.loc': 'limits',
  },
} as const;

export type TermKey = keyof (typeof TERMS)['uk'];

/** Підставляє `{@term}` з TERMS[locale]; невідомі ключі лишає як є. */
export function applyTerms(text: string, locale: keyof typeof TERMS = 'uk'): string {
  const terms: Record<string, string> = TERMS[locale];
  return text.replace(/\{@([\w.]+)\}/g, (match, key: string) => terms[key] ?? match);
}
