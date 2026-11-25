import type { Account, Category, TransactionType } from '../app/model.js';
import { type CurrencyCode, minorUnitFactor } from '../money/currency.js';
import { MoneyParseError, parseMoney } from '../money/parse.js';
import { type LocalDate, addDays, localDate } from '../time/local-date.js';
import { relativeDayOffset } from '../time/relative.js';
import { matchAccount, matchCategory, normalizeWord } from './match.js';

export interface EntryContext {
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
  /** «Сьогодні» в таймзоні household. */
  readonly today: LocalDate;
}

/** Сума як десятковий рядок без валюти (`1250`, `1.25`) або два варіанти, якщо роздільник неоднозначний. */
export type ParsedAmount =
  | { readonly kind: 'exact'; readonly value: string }
  | {
      readonly kind: 'ambiguous';
      readonly options: readonly [string, string];
      readonly input: string;
    };

interface EntryCommon {
  readonly amount: ParsedAmount;
  /** Валюта, якщо явно вказана в тексті. */
  readonly currency: CurrencyCode | null;
  /** Явна дата (`вчора`, `21.11`); null — момент повідомлення. */
  readonly localDate: LocalDate | null;
  readonly note: string | null;
  readonly raw: string;
}

export interface ParsedTransactionEntry extends EntryCommon {
  readonly kind: 'transaction';
  readonly type: TransactionType;
  readonly accountId: string | null;
  readonly categoryId: string | null;
}

export interface ParsedTransferEntry extends EntryCommon {
  readonly kind: 'transfer';
  readonly fromAccountId: string | null;
  readonly toAccountId: string | null;
}

export type ParsedEntry =
  | ParsedTransactionEntry
  | ParsedTransferEntry
  | {
      readonly kind: 'error';
      readonly reason: 'no_amount' | 'invalid_amount';
      readonly raw: string;
    };

const CURRENCY_WORDS: ReadonlyMap<string, CurrencyCode> = new Map([
  ['грн', 'UAH'],
  ['грн.', 'UAH'],
  ['гривень', 'UAH'],
  ['гривні', 'UAH'],
  ['гривня', 'UAH'],
  ['uah', 'UAH'],
  ['₴', 'UAH'],
  ['$', 'USD'],
  ['usd', 'USD'],
  ['дол', 'USD'],
  ['дол.', 'USD'],
  ['долар', 'USD'],
  ['долари', 'USD'],
  ['доларів', 'USD'],
  ['бакс', 'USD'],
  ['бакси', 'USD'],
  ['баксів', 'USD'],
  ['€', 'EUR'],
  ['eur', 'EUR'],
  ['євро', 'EUR'],
]);
const CURRENCY_ALT = [...CURRENCY_WORDS.keys()]
  .sort((a, b) => b.length - a.length)
  .map((w) => w.replace(/[.$]/g, '\\$&'))
  .join('|');
const AMOUNT_RE = new RegExp(
  `^(\\+)?(${CURRENCY_ALT})?(\\d[\\d.,']*?)(к|k|тис\\.?)?(${CURRENCY_ALT})?[.,!;:]?$`,
  'u',
);
const THOUSANDS_WORDS = new Set([
  'к',
  'k',
  'тис',
  'тис.',
  'тисяч',
  'тисячі',
  'тыс',
  'тыс.',
  'тысяч',
]);
const DATE_RE = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?$/;

const TRANSFER_VERBS =
  /^(переказ|переказав|переказала|переказати|перекинув|перекинула|перекинути|переклав|переклала|зняв|зняла|зняти|поповнив|поповнила|поповнити|поповнення|відклав|відклала|transfer)$/;
/** «поповнив накопичувальний з привату»: рахунок одразу після дієслова — куди. */
const TOPUP_VERBS = /^(поповнив|поповнила|поповнити|поповнення|відклав|відклала)$/;
const INCOME_WORDS = new Set([
  'отримав',
  'отримала',
  'дохід',
  'прихід',
  'надійшло',
  'надійшла',
  'income',
  'заробив',
  'заробила',
]);
const FROM_WORDS = new Set(['з', 'із', 'зі', 'from']);
const TO_WORDS = new Set(['на', 'в', 'у', 'до', 'to']);
const STOP_WORDS = new Set([...FROM_WORDS, ...TO_WORDS, 'за', '→']);

/** «1.5к» → «1500»: множимо десятковий рядок на 1000 без float. */
function thousands(num: string): string | null {
  const m = /^(\d+)(?:[.,](\d{1,3}))?$/.exec(num);
  if (!m) return null;
  const digits = `${m[1] ?? ''}${(m[2] ?? '').padEnd(3, '0')}`.replace(/^0+(?=\d)/, '');
  return digits;
}

function minorToDecimal(minor: bigint, currency: CurrencyCode): string {
  const factor = minorUnitFactor(currency);
  const int = minor / factor;
  const frac = minor % factor;
  if (frac === 0n) return int.toString();
  const width = factor.toString().length - 1;
  return `${int.toString()}.${frac.toString().padStart(width, '0').replace(/0+$/, '')}`;
}

/**
 * Розбирає суму без валюти. «1к» / «1,5к» / «2k» — тисячі (рішення фази 1).
 * «1,250» / «1.250» — неоднозначно: повертаємо обидва варіанти, бот перепитує.
 */
export function parseAmountText(
  input: string,
  currency: CurrencyCode = 'UAH',
): ParsedAmount | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, ' ');
  const k = /^(\d+(?:[.,]\d{1,3})?)\s?(к|k|тис\.?|тисяч|тисячі|тыс\.?|тысяч)$/u.exec(s);
  if (k) {
    const v = thousands(k[1] ?? '');
    return v === null ? null : { kind: 'exact', value: v };
  }
  try {
    const m = parseMoney(s, { defaultCurrency: currency });
    if (m.amount <= 0n) return null;
    return { kind: 'exact', value: minorToDecimal(m.amount, m.currency) };
  } catch (error) {
    if (error instanceof MoneyParseError && error.reason === 'AMBIGUOUS_SEPARATOR') {
      const digits = s.replace(/[^\d.,]/g, '');
      const sep = digits.includes(',') ? ',' : '.';
      const [int = '', frac = ''] = digits.split(sep);
      return {
        kind: 'ambiguous',
        options: [`${int}${frac}`, `${int}.${frac.replace(/0+$/, '') || '0'}`],
        input: digits,
      };
    }
    return null;
  }
}

function parseDateToken(token: string, today: LocalDate): LocalDate | null {
  const m = DATE_RE.exec(token);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const thisYear = Number(today.slice(0, 4));
  let year = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : thisYear;
  try {
    let d = localDate(year, month, day);
    if (!m[3] && d > today) {
      year -= 1;
      d = localDate(year, month, day);
    }
    return d;
  } catch {
    return null;
  }
}

interface Token {
  readonly text: string;
  readonly norm: string;
  used: boolean;
}

/**
 * Ручний формат бота (без AI): «кава 65», «таксі 240 вчора», «зарплата +35к»,
 * «продукти 1 250,50 з моно», «переказ 2000 моно → готівка»,
 * «перекинув 5000 з картки на накопичувальний».
 */
export function parseEntryText(text: string, ctx: EntryContext): ParsedEntry {
  const raw = text.trim();
  const prepared = raw.replace(/\s*(→|->|=>)\s*/g, ' → ');
  const tokens: Token[] = prepared
    .split(/\s+/)
    .filter((t) => t.length > 0)
    .map((t) => ({ text: t, norm: t.normalize('NFKC').toLowerCase(), used: false }));

  // --- сума ---
  let amount: ParsedAmount | null = null;
  let currency: CurrencyCode | null = null;
  let plus = false;
  let bad = false;
  for (let i = 0; i < tokens.length && !amount; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const m = AMOUNT_RE.exec(tok.norm);
    if (!m) continue;
    // «21.11 кава 65»: схоже на дату, а сума далі — це дата
    if (DATE_RE.test(tok.norm) && tokens.slice(i + 1).some((t) => AMOUNT_RE.test(t.norm))) continue;
    let num = m[3] ?? '';
    const cur = m[2] ?? m[5];
    let mult = m[4] !== undefined;
    tok.used = true;
    plus = m[1] !== undefined;
    if (cur) currency = CURRENCY_WORDS.get(cur) ?? null;
    let j = i + 1;
    // «1 250» — розділювач тисяч пробілом
    while (/^\d{1,3}$/.test(num) || / \d{3}$/.test(num)) {
      const next = tokens[j];
      if (!next || !/^\d{3}([.,]\d{1,2})?$/.test(next.norm)) break;
      num = `${num} ${next.norm}`;
      next.used = true;
      j++;
    }
    const next = tokens[j];
    if (!mult && next && THOUSANDS_WORDS.has(next.norm)) {
      mult = true;
      next.used = true;
      j++;
    }
    const after = tokens[j];
    if (!currency && after && CURRENCY_WORDS.has(after.norm.replace(/[,!;:]$/, ''))) {
      currency = CURRENCY_WORDS.get(after.norm.replace(/[,!;:]$/, '')) ?? null;
      after.used = true;
    }
    const prev = tokens[i - 1];
    if (!currency && prev && !prev.used && CURRENCY_WORDS.has(prev.norm)) {
      currency = CURRENCY_WORDS.get(prev.norm) ?? null;
      prev.used = true;
    }
    const parsed = mult
      ? (() => {
          const v = thousands(num.replace(/ /g, ''));
          return v === null ? null : ({ kind: 'exact', value: v } as const);
        })()
      : parseAmountText(num, currency ?? 'UAH');
    if (!parsed) bad = true;
    amount = parsed;
    if (!parsed) break;
  }
  if (bad) return { kind: 'error', reason: 'invalid_amount', raw };
  if (!amount) return { kind: 'error', reason: 'no_amount', raw };

  // --- дата ---
  let date: LocalDate | null = null;
  for (const tok of tokens) {
    if (tok.used) continue;
    const offset = relativeDayOffset(tok.norm);
    const d = offset !== null ? addDays(ctx.today, offset) : parseDateToken(tok.norm, ctx.today);
    if (d) {
      date = d;
      tok.used = true;
      break;
    }
  }

  // --- переказ чи транзакція ---
  const isTransfer = tokens.some(
    (t) => TRANSFER_VERBS.test(normalizeWord(t.norm)) || t.norm === '→',
  );
  if (isTransfer) {
    let from: Account | null = null;
    let to: Account | null = null;
    let role: 'from' | 'to' | null = null;
    for (const tok of tokens) {
      if (tok.used) continue;
      const w = normalizeWord(tok.norm);
      if (TRANSFER_VERBS.test(w)) {
        tok.used = true;
        if (TOPUP_VERBS.test(w)) role = 'to';
        continue;
      }
      if (tok.norm === '→') {
        tok.used = true;
        role = 'to';
        continue;
      }
      if (FROM_WORDS.has(w)) {
        tok.used = true;
        role = 'from';
        continue;
      }
      if (TO_WORDS.has(w)) {
        tok.used = true;
        role = 'to';
        continue;
      }
      const acc = matchAccount(tok.norm, ctx.accounts);
      if (!acc) continue;
      tok.used = true;
      if (role === 'to' || (role === null && from)) to ??= acc;
      else from ??= acc;
      role = null;
    }
    return {
      kind: 'transfer',
      amount,
      currency,
      localDate: date,
      note: noteOf(tokens),
      raw,
      fromAccountId: from?.id ?? null,
      toAccountId: to?.id ?? null,
    };
  }

  let account: Account | null = null;
  let category: Category | null = null;
  let income = plus;
  let afterFrom = false;
  for (const tok of tokens) {
    if (tok.used) continue;
    const w = normalizeWord(tok.norm);
    if (INCOME_WORDS.has(w)) income = true;
    if (FROM_WORDS.has(w) || TO_WORDS.has(w)) {
      afterFrom = true;
      continue;
    }
    if (!category) {
      const c = matchCategory(w, ctx.categories);
      if (c) {
        category = c;
        afterFrom = false;
        continue; // слово категорії лишається в нотатці
      }
    }
    if (!account && (afterFrom || w.length >= 3)) {
      const a = matchAccount(w, ctx.accounts);
      if (a) {
        account = a;
        tok.used = true;
      }
    }
    afterFrom = false;
  }
  // прийменник перед рахунком («з моно») не потрапляє в нотатку
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i];
    const n = tokens[i + 1];
    if (
      t &&
      n &&
      n.used &&
      !t.used &&
      (FROM_WORDS.has(normalizeWord(t.norm)) || TO_WORDS.has(normalizeWord(t.norm)))
    ) {
      t.used = true;
    }
  }
  const type: TransactionType = category ? category.kind : income ? 'income' : 'expense';
  return {
    kind: 'transaction',
    type,
    amount,
    currency,
    localDate: date,
    note: noteOf(tokens),
    raw,
    accountId: account?.id ?? null,
    categoryId: category?.id ?? null,
  };
}

function noteOf(tokens: readonly Token[]): string | null {
  const words = tokens
    .filter(
      (t) =>
        !t.used &&
        !STOP_WORDS.has(normalizeWord(t.norm)) &&
        !INCOME_WORDS.has(normalizeWord(t.norm)),
    )
    .map((t) => t.text.replace(/[,;:]$/, ''));
  const note = words.join(' ').trim();
  return note === '' ? null : note.slice(0, 500);
}
