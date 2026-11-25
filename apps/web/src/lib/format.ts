import { type LocalDate, type Money, formatMoney, toPlainDate } from '@crab/core';
import type { Locale } from '../i18n';

export function fmtMoney(value: Money, locale: Locale, opts: { sign?: boolean } = {}): string {
  const text = formatMoney(value, { locale, fraction: 'auto' });
  return opts.sign && value.amount > 0n ? `+${text}` : text;
}

/** Значення для поля вводу суми, яке назад розбере parseMoney. */
export function moneyInputValue(value: Money): string {
  return formatMoney(value, { locale: 'uk', display: 'none', fraction: 'auto' }).replace(
    /\u00A0/g,
    '',
  );
}

export function fmtDate(
  date: LocalDate,
  locale: Locale,
  opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' },
): string {
  const d = toPlainDate(date);
  // Форматуємо календарну дату без таймзони (UTC-полудень, щоб не зсунулася).
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    ...opts,
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(d.year, d.month - 1, d.day, 12)));
}

export function fmtMonthTitle(endExclusive: LocalDate, locale: Locale): string {
  // Бюджетний місяць позначається місяцем, у якому він закінчується.
  const d = toPlainDate(endExclusive).subtract({ days: 1 });
  const text = new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(d.year, d.month - 1, 15)));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Курс для показу: до 4 знаків після коми (у БД — повна точність). */
export function fmtRate(rate: string, locale: Locale): string {
  return new Intl.NumberFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    maximumFractionDigits: 4,
  }).format(Number(rate));
}

/** Назва бюджетного місяця за ключем `YYYY-MM` або першим днем `YYYY-MM-01` («Листопад 2026 р.»). */
export function fmtMonthKey(key: string, locale: Locale): string {
  const [y = '1970', m = '1'] = key.split('-');
  const text = new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(Number(y), Number(m) - 1, 15)));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
