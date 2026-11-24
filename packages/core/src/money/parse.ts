import { DomainError } from '../errors.js';
import { type CurrencyCode, DEFAULT_CURRENCY, currencyInfo, minorUnitFactor } from './currency.js';
import { type Money, money } from './money.js';

export type MoneyParseErrorReason =
  'EMPTY' | 'INVALID_FORMAT' | 'AMBIGUOUS_SEPARATOR' | 'TOO_MANY_DECIMALS' | 'CONFLICTING_CURRENCY';

export class MoneyParseError extends DomainError {
  constructor(
    readonly reason: MoneyParseErrorReason,
    readonly input: string,
  ) {
    super(`MONEY_PARSE_${reason}`, `Cannot parse money "${input}": ${reason}`);
  }
}

export interface ParseMoneyOptions {
  /** Валюта, якщо у рядку її не вказано. За замовчуванням — UAH. */
  defaultCurrency?: CurrencyCode;
}

/** Позначення валют у вводі користувача (у нижньому регістрі). Довші — першими. */
const CURRENCY_TOKENS: readonly (readonly [string, CurrencyCode])[] = (
  [
    ['гривень', 'UAH'],
    ['гривні', 'UAH'],
    ['гривня', 'UAH'],
    ['гривен', 'UAH'],
    ['грн.', 'UAH'],
    ['грн', 'UAH'],
    ['uah', 'UAH'],
    ['hrn', 'UAH'],
    ['₴', 'UAH'],
    ['доларів', 'USD'],
    ['долара', 'USD'],
    ['долари', 'USD'],
    ['долар', 'USD'],
    ['баксів', 'USD'],
    ['бакси', 'USD'],
    ['бакс', 'USD'],
    ['дол.', 'USD'],
    ['дол', 'USD'],
    ['usd', 'USD'],
    ['$', 'USD'],
    ['євро', 'EUR'],
    ['eur', 'EUR'],
    ['€', 'EUR'],
  ] as const
)
  .slice()
  .sort((a, b) => b[0].length - a[0].length);

const SPACES = /[\s\u00A0\u202F\u2009']/g;
const MINUS = /^[-−–]/;

function stripPrefixCurrency(s: string): [string, CurrencyCode | null] {
  for (const [token, code] of CURRENCY_TOKENS) {
    if (s.startsWith(token)) return [s.slice(token.length).trimStart(), code];
  }
  return [s, null];
}

function stripSuffixCurrency(s: string): [string, CurrencyCode | null] {
  for (const [token, code] of CURRENCY_TOKENS) {
    if (s.endsWith(token)) {
      const before = s.slice(0, -token.length);
      // Літерний токен має бути відокремлений від числа пробілом або йти одразу після цифри.
      return [before.trimEnd(), code];
    }
  }
  return [s, null];
}

/**
 * Розбирає суму з рядка користувача в Money (мінімальні одиниці, без float).
 *
 * Підтримує: `1250`, `65.50`, `65,5`, `1 250,00`, `1 250.00`, `1,250.00`, `1.250,00`,
 * `1.250.000`, `65 грн`, `₴65`, `$12.50`, `12 usd`, `-65`, `−65 грн`.
 *
 * Правила для роздільників:
 * - пробіли (у т.ч. NBSP) та апостроф — лише як розділювач тисяч (групи по 3 цифри);
 * - є і `.` і `,` → останній з них десятковий;
 * - один роздільник, що зустрічається кілька разів → розділювач тисяч;
 * - один роздільник один раз: 1–2 цифри після нього → десятковий;
 *   рівно 3 цифри (`1,250`, `1.250`) → неоднозначно, кидаємо AMBIGUOUS_SEPARATOR
 *   (бот має перепитати, а не вгадувати);
 * - більше знаків після коми, ніж minorUnits валюти → TOO_MANY_DECIMALS (без тихого округлення).
 */
export function parseMoney(input: string, options: ParseMoneyOptions = {}): Money {
  const original = input;
  let s = input.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  if (s === '') throw new MoneyParseError('EMPTY', original);

  let negative = false;
  if (MINUS.test(s)) {
    negative = true;
    s = s.slice(1).trimStart();
  }
  const [afterPrefix, prefix] = stripPrefixCurrency(s);
  s = afterPrefix;
  if (!negative && MINUS.test(s)) {
    negative = true;
    s = s.slice(1).trimStart();
  }
  const [afterSuffix, suffix] = stripSuffixCurrency(s);
  s = afterSuffix;

  if (prefix && suffix && prefix !== suffix) {
    throw new MoneyParseError('CONFLICTING_CURRENCY', original);
  }
  const currency = prefix ?? suffix ?? options.defaultCurrency ?? DEFAULT_CURRENCY;
  const amount = parseDecimalToMinor(s, currencyInfo(currency).minorUnits, original);
  const minor = amount.integer * minorUnitFactor(currency) + amount.fraction;
  return money(negative ? -minor : minor, currency);
}

/** Як parseMoney, але повертає null замість помилки. */
export function tryParseMoney(input: string, options: ParseMoneyOptions = {}): Money | null {
  try {
    return parseMoney(input, options);
  } catch (error) {
    if (error instanceof MoneyParseError) return null;
    throw error;
  }
}

function parseDecimalToMinor(
  raw: string,
  minorUnits: number,
  original: string,
): { integer: bigint; fraction: bigint } {
  if (!/^\d[\d\s\u00A0\u202F\u2009'.,]*$/.test(raw) || !/\d$/.test(raw)) {
    throw new MoneyParseError('INVALID_FORMAT', original);
  }

  const lastDot = raw.lastIndexOf('.');
  const lastComma = raw.lastIndexOf(',');
  let decimalSep: '.' | ',' | null = null;
  let groupSep: '.' | ',' | null = null;

  if (lastDot >= 0 && lastComma >= 0) {
    decimalSep = lastDot > lastComma ? '.' : ',';
    groupSep = decimalSep === '.' ? ',' : '.';
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const occurrences = raw.split(sep).length - 1;
    if (occurrences > 1) {
      groupSep = sep;
    } else {
      const digitsAfter = raw.length - raw.indexOf(sep) - 1;
      if (digitsAfter === 3) throw new MoneyParseError('AMBIGUOUS_SEPARATOR', original);
      decimalSep = sep;
    }
  }

  let intPart = raw;
  let fracPart = '';
  if (decimalSep) {
    const idx = raw.lastIndexOf(decimalSep);
    intPart = raw.slice(0, idx);
    fracPart = raw.slice(idx + 1);
    if (!/^\d+$/.test(fracPart)) throw new MoneyParseError('INVALID_FORMAT', original);
  }

  // Нормалізуємо всі розділювачі тисяч до пробілу й перевіряємо групи по 3 цифри.
  let grouped = intPart.replace(SPACES, ' ');
  if (groupSep) grouped = grouped.split(groupSep).join(' ');
  if (grouped.includes(' ')) {
    if (!/^\d{1,3}( \d{3})+$/.test(grouped)) throw new MoneyParseError('INVALID_FORMAT', original);
    grouped = grouped.replaceAll(' ', '');
  }
  if (!/^\d+$/.test(grouped)) throw new MoneyParseError('INVALID_FORMAT', original);

  if (fracPart.length > minorUnits) throw new MoneyParseError('TOO_MANY_DECIMALS', original);

  return {
    integer: BigInt(grouped),
    fraction: fracPart === '' ? 0n : BigInt(fracPart.padEnd(minorUnits, '0')),
  };
}
