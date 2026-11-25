import { DomainError } from '../errors.js';

/**
 * Реєстр підтримуваних валют. Додати валюту = додати запис сюди (ISO 4217).
 * `minorUnits` — кількість знаків після коми (UAH/USD/EUR: 2 → копійки/центи).
 */
const CURRENCY_TABLE = {
  UAH: { code: 'UAH', minorUnits: 2, symbol: '₴', ukSuffix: 'грн' },
  USD: { code: 'USD', minorUnits: 2, symbol: '$', ukSuffix: '$' },
  EUR: { code: 'EUR', minorUnits: 2, symbol: '€', ukSuffix: '€' },
  PLN: { code: 'PLN', minorUnits: 2, symbol: 'zł', ukSuffix: 'zł' },
} as const;

export type CurrencyCode = keyof typeof CURRENCY_TABLE;

export interface CurrencyInfo {
  readonly code: CurrencyCode;
  readonly minorUnits: number;
  /** Символ для en-формату (`₴1,250.00`). */
  readonly symbol: string;
  /** Позначення після числа в uk-форматі (`1 250,00 грн`). */
  readonly ukSuffix: string;
}

export const CURRENCIES: Readonly<Record<CurrencyCode, CurrencyInfo>> = CURRENCY_TABLE;

/** Базова валюта household за замовчуванням (див. SPEC §13). */
export const DEFAULT_CURRENCY: CurrencyCode = 'UAH';

export class UnknownCurrencyError extends DomainError {
  constructor(readonly currency: string) {
    super('UNKNOWN_CURRENCY', `Unsupported currency: ${currency}`);
  }
}

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.hasOwn(CURRENCIES, value);
}

export function assertCurrencyCode(value: string): CurrencyCode {
  const upper = value.toUpperCase();
  if (!isCurrencyCode(upper)) throw new UnknownCurrencyError(value);
  return upper;
}

export function currencyInfo(code: CurrencyCode): CurrencyInfo {
  return CURRENCIES[code];
}

/** 10^minorUnits як bigint (UAH → 100n). */
export function minorUnitFactor(code: CurrencyCode): bigint {
  return 10n ** BigInt(CURRENCIES[code].minorUnits);
}
