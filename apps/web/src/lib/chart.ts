import { type CurrencyCode, type Money, currencyInfo, money } from '@crab/core';
import type { Locale } from '../i18n';
import { fmtMoney } from './format';

/**
 * Значення для осей графіків (number у основних одиницях). Лише для малювання: усі підписи сум
 * беруться з точних Money (bigint) через `fmtMoney`.
 */
export function toMajor(value: Money): number {
  return Number(value.amount) / 10 ** currencyInfo(value.currency).minorUnits;
}

/** Підпис суми з числа осі (для тултіпів Recharts). */
export function fmtMajor(value: number, currency: CurrencyCode, locale: Locale): string {
  const factor = 10 ** currencyInfo(currency).minorUnits;
  return fmtMoney(money(BigInt(Math.round(value * factor)), currency), locale);
}

/** Компактний підпис осі: «12 тис.» / «12K». */
export function fmtAxis(value: number, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

/** Палітра категорій і рахунків (стабільна за індексом). */
export const PALETTE = [
  '#e4572e',
  '#2e86ab',
  '#f3a712',
  '#1f9d55',
  '#7d5ba6',
  '#d1495b',
  '#00798c',
  '#8d6a9f',
  '#edae49',
  '#66a182',
  '#9aa5b1',
];

export function colorAt(i: number): string {
  return PALETTE[i % PALETTE.length] ?? '#9aa5b1';
}
