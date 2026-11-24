import { DomainError } from '../errors.js';
import { type CurrencyCode, DEFAULT_CURRENCY, assertCurrencyCode } from './currency.js';

/**
 * Гроші — ціле число мінімальних одиниць (копійки/центи) + валюта. Ніяких float.
 *
 * `amount` — bigint, тому немає межі Number.MAX_SAFE_INTEGER; у Postgres це `bigint`
 * (до 9.2·10^18 мінімальних одиниць — див. `assertFitsPostgresBigint`).
 * Об'єкти незмінні (frozen).
 */
export interface Money {
  readonly amount: bigint;
  readonly currency: CurrencyCode;
}

/** Серіалізоване представлення для JSON / API: amount — рядок, щоб не втратити точність. */
export interface MoneyJson {
  amount: string;
  currency: CurrencyCode;
}

export class CurrencyMismatchError extends DomainError {
  constructor(
    readonly left: CurrencyCode,
    readonly right: CurrencyCode,
  ) {
    super('CURRENCY_MISMATCH', `Currency mismatch: ${left} vs ${right}`);
  }
}

export class InvalidAmountError extends DomainError {
  constructor(message: string) {
    super('INVALID_AMOUNT', message);
  }
}

const PG_BIGINT_MAX = 9_223_372_036_854_775_807n;
const PG_BIGINT_MIN = -9_223_372_036_854_775_808n;

function toBigIntAmount(amount: bigint | number | string): bigint {
  if (typeof amount === 'bigint') return amount;
  if (typeof amount === 'number') {
    if (!Number.isSafeInteger(amount)) {
      throw new InvalidAmountError(
        `Minor-unit amount must be a safe integer, got ${String(amount)}. Use bigint for larger values.`,
      );
    }
    return BigInt(amount);
  }
  if (!/^-?\d+$/.test(amount)) {
    throw new InvalidAmountError(`Minor-unit amount must be an integer string, got "${amount}"`);
  }
  return BigInt(amount);
}

/**
 * Створює Money з суми в МІНІМАЛЬНИХ одиницях: `money(6550n, 'UAH')` = 65,50 грн.
 * `number` дозволено лише як безпечне ціле (без дробів).
 */
export function money(
  amountMinor: bigint | number | string,
  currency: string = DEFAULT_CURRENCY,
): Money {
  return Object.freeze({
    amount: toBigIntAmount(amountMinor),
    currency: assertCurrencyCode(currency),
  });
}

export function zero(currency: CurrencyCode = DEFAULT_CURRENCY): Money {
  return money(0n, currency);
}

export function isMoney(value: unknown): value is Money {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Money).amount === 'bigint' &&
    typeof (value as Money).currency === 'string'
  );
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amount + b.amount, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amount - b.amount, a.currency);
}

export function negate(a: Money): Money {
  return money(-a.amount, a.currency);
}

export function abs(a: Money): Money {
  return a.amount < 0n ? negate(a) : a;
}

/** Множення на ціле число (кількість позицій тощо). Для дробових коефіцієнтів — `allocate`/FX. */
export function multiply(a: Money, factor: bigint | number): Money {
  const f = typeof factor === 'bigint' ? factor : toBigIntAmount(factor);
  return money(a.amount * f, a.currency);
}

/** Сума списку. Порожній список → 0 у вказаній валюті. */
export function sum(items: readonly Money[], currency: CurrencyCode = DEFAULT_CURRENCY): Money {
  let total = zero(items[0]?.currency ?? currency);
  for (const item of items) total = add(total, item);
  return total;
}

/** −1 / 0 / 1. Кидає CurrencyMismatchError для різних валют. */
export function compare(a: Money, b: Money): -1 | 0 | 1 {
  assertSameCurrency(a, b);
  if (a.amount < b.amount) return -1;
  if (a.amount > b.amount) return 1;
  return 0;
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.amount === b.amount;
}

export const greaterThan = (a: Money, b: Money): boolean => compare(a, b) === 1;
export const lessThan = (a: Money, b: Money): boolean => compare(a, b) === -1;
export const isZero = (a: Money): boolean => a.amount === 0n;
export const isNegative = (a: Money): boolean => a.amount < 0n;
export const isPositive = (a: Money): boolean => a.amount > 0n;

export function min(a: Money, b: Money): Money {
  return compare(a, b) <= 0 ? a : b;
}

export function max(a: Money, b: Money): Money {
  return compare(a, b) >= 0 ? a : b;
}

export function moneyToJSON(a: Money): MoneyJson {
  return { amount: a.amount.toString(), currency: a.currency };
}

export function moneyFromJSON(json: MoneyJson): Money {
  return money(json.amount, json.currency);
}

/** Перевірка перед записом у колонку Postgres `bigint`. */
export function assertFitsPostgresBigint(a: Money): void {
  if (a.amount > PG_BIGINT_MAX || a.amount < PG_BIGINT_MIN) {
    throw new InvalidAmountError(`Amount ${a.amount.toString()} does not fit Postgres bigint`);
  }
}
