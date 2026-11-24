import { DomainError } from '../errors.js';
import { type CurrencyCode, assertCurrencyCode, currencyInfo } from './currency.js';
import { CurrencyMismatchError, type Money, money } from './money.js';
import { DEFAULT_ROUNDING, type RoundingMode, divRound } from './rounding.js';

/**
 * Знімок курсу на конкретну дату (SPEC §M2): зберігається разом із транзакцією,
 * історія НЕ перераховується заднім числом.
 *
 * `rate` — десятковий рядок: скільки одиниць `quote` коштує 1 одиниця `base`
 * у МАЖОРНИХ одиницях. Приклад: base USD, quote UAH, rate "41.2345" → 1 $ = 41,2345 грн.
 * Рядок, а не number, — щоб не тягнути float у розрахунки (у БД — numeric).
 */
export interface FxRateSnapshot {
  readonly base: CurrencyCode;
  readonly quote: CurrencyCode;
  readonly rate: string;
  /** Дата/момент, на який діє курс (ISO 8601). */
  readonly asOf: string;
  /** Звідки курс (наприклад, `nbu`, `manual`). */
  readonly source?: string;
}

export class InvalidFxRateError extends DomainError {
  constructor(message: string) {
    super('INVALID_FX_RATE', message);
  }
}

const MAX_RATE_DECIMALS = 12;

interface Rational {
  num: bigint;
  den: bigint;
}

function parseRate(rate: string): Rational {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (!match) throw new InvalidFxRateError(`Rate must be a positive decimal string, got "${rate}"`);
  const intPart = match[1] ?? '0';
  const frac = match[2] ?? '';
  if (frac.length > MAX_RATE_DECIMALS) {
    throw new InvalidFxRateError(`Rate has more than ${MAX_RATE_DECIMALS} decimals: "${rate}"`);
  }
  const num = BigInt(intPart + frac);
  if (num === 0n) throw new InvalidFxRateError('Rate must be greater than zero');
  return { num, den: 10n ** BigInt(frac.length) };
}

export function createFxRateSnapshot(input: {
  base: string;
  quote: string;
  rate: string;
  asOf: string;
  source?: string;
}): FxRateSnapshot {
  const base = assertCurrencyCode(input.base);
  const quote = assertCurrencyCode(input.quote);
  if (base === quote) throw new InvalidFxRateError('Base and quote currencies must differ');
  parseRate(input.rate);
  return Object.freeze({
    base,
    quote,
    rate: input.rate.trim(),
    asOf: input.asOf,
    ...(input.source === undefined ? {} : { source: input.source }),
  });
}

export interface ConvertOptions {
  /** За замовчуванням `half-even` (банківське округлення до мінімальної одиниці). */
  rounding?: RoundingMode;
}

/**
 * Конвертує суму за знімком курсу з ОДНИМ округленням до мінімальної одиниці цільової валюти.
 *
 * - `value.currency === base` → множимо на rate (USD → UAH);
 * - `value.currency === quote` → ділимо на rate (UAH → USD);
 * - інша валюта → CurrencyMismatchError.
 *
 * Обчислення повністю в bigint: minor_to = minor_from × rate × 10^(mu_to − mu_from),
 * округлення — `options.rounding` (за замовчуванням half-even). Конвертація туди-назад
 * не обов'язково повертає вихідну суму — тому зберігаємо і оригінал, і знімок курсу.
 */
export function convert(
  value: Money,
  snapshot: FxRateSnapshot,
  options: ConvertOptions = {},
): Money {
  const rounding = options.rounding ?? DEFAULT_ROUNDING;
  const { num, den } = parseRate(snapshot.rate);

  let target: CurrencyCode;
  let numerator: bigint;
  let denominator: bigint;
  if (value.currency === snapshot.base) {
    target = snapshot.quote;
    numerator = value.amount * num;
    denominator = den;
  } else if (value.currency === snapshot.quote) {
    target = snapshot.base;
    numerator = value.amount * den;
    denominator = num;
  } else {
    throw new CurrencyMismatchError(value.currency, snapshot.base);
  }

  const muFrom = currencyInfo(value.currency).minorUnits;
  const muTo = currencyInfo(target).minorUnits;
  if (muTo >= muFrom) numerator *= 10n ** BigInt(muTo - muFrom);
  else denominator *= 10n ** BigInt(muFrom - muTo);

  return money(divRound(numerator, denominator, rounding), target);
}
