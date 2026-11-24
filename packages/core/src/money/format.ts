import { currencyInfo, minorUnitFactor } from './currency.js';
import type { Money } from './money.js';

export type MoneyLocale = 'uk' | 'en';

export interface FormatMoneyOptions {
  /** За замовчуванням `uk`. */
  locale?: MoneyLocale;
  /** `symbol` (грн / ₴ / $), `code` (UAH / USD) або `none`. За замовчуванням `symbol`. */
  display?: 'symbol' | 'code' | 'none';
  /** `always` — завжди 2 знаки; `auto` — ховати `,00` для цілих сум. За замовчуванням `always`. */
  fraction?: 'always' | 'auto';
}

const NBSP = '\u00A0';

const LOCALE_RULES = {
  uk: { group: NBSP, decimal: ',' },
  en: { group: ',', decimal: '.' },
} as const;

function groupDigits(digits: string, sep: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/**
 * Форматує гроші детерміновано (без Intl, щоб результат не залежав від версії ICU у Node/браузері).
 *
 * uk: `1 250,00 грн`, `12,50 $`, `-65,00 грн` (розділювач тисяч — NBSP).
 * en: `₴1,250.00`, `$12.50`, `-$12.50`.
 */
export function formatMoney(value: Money, options: FormatMoneyOptions = {}): string {
  const locale = options.locale ?? 'uk';
  const display = options.display ?? 'symbol';
  const rules = LOCALE_RULES[locale];
  const info = currencyInfo(value.currency);

  const negative = value.amount < 0n;
  const absAmount = negative ? -value.amount : value.amount;
  const factor = minorUnitFactor(value.currency);
  const integer = (absAmount / factor).toString();
  const fraction = (absAmount % factor).toString().padStart(info.minorUnits, '0');

  let number = groupDigits(integer, rules.group);
  const hideFraction = options.fraction === 'auto' && /^0*$/.test(fraction);
  if (info.minorUnits > 0 && !hideFraction) number += rules.decimal + fraction;

  const sign = negative ? '-' : '';
  if (display === 'none') return sign + number;
  if (display === 'code') {
    return locale === 'uk'
      ? `${sign}${number}${NBSP}${info.code}`
      : `${sign}${info.code}${NBSP}${number}`;
  }
  return locale === 'uk'
    ? `${sign}${number}${NBSP}${info.ukSuffix}`
    : `${sign}${info.symbol}${number}`;
}
