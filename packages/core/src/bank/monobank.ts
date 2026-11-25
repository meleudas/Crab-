import { type CurrencyCode, isCurrencyCode } from '../money/currency.js';
import { type CategoryPath, categoryForMcc } from './mcc.js';

/**
 * Монобанк, особистий API (https://api.monobank.ua/docs/): типи відповідей, нормалізація
 * операцій у формат сервера (RPC monobank_*), планування вікон виписки. Без I/O.
 */

export const MONOBANK_API = 'https://api.monobank.ua';
/** Максимальне вікно виписки: 31 доба + 1 година (документація моно). Беремо рівно 31 добу. */
export const STATEMENT_WINDOW_SEC = 31 * 24 * 60 * 60;
/** Моно віддає щонайбільше 500 операцій за запит (від `to` до `from`). */
export const STATEMENT_PAGE_LIMIT = 500;
/** client-info і виписка — не частіше 1 разу на 60 с. */
export const MONOBANK_RATE_LIMIT_SEC = 60;
export const IMPORT_DEPTHS = [0, 1, 3, 6, 12] as const;
export type ImportDepth = (typeof IMPORT_DEPTHS)[number];

/** ISO 4217 numeric → alpha для валют, які підтримує Crabs. */
const ISO_NUMERIC: Readonly<Record<number, CurrencyCode>> = {
  980: 'UAH',
  840: 'USD',
  978: 'EUR',
  985: 'PLN',
};

const ISO_NUMERIC_ANY: Readonly<Record<number, string>> = {
  ...ISO_NUMERIC,
  826: 'GBP',
  203: 'CZK',
  756: 'CHF',
  348: 'HUF',
  946: 'RON',
  949: 'TRY',
  124: 'CAD',
  392: 'JPY',
};

export function currencyFromIsoNumeric(code: number): CurrencyCode | null {
  const alpha = ISO_NUMERIC[code];
  return alpha && isCurrencyCode(alpha) ? alpha : null;
}

/** Для показу непідтримуваних валют («GBP — поки не підтримується»). */
export function currencyLabelFromIsoNumeric(code: number): string {
  return ISO_NUMERIC_ANY[code] ?? String(code);
}

export interface MonoAccount {
  readonly id: string;
  readonly sendId?: string;
  readonly balance: number;
  readonly creditLimit?: number;
  readonly type?: string;
  readonly currencyCode: number;
  readonly cashbackType?: string;
  readonly maskedPan?: readonly string[];
  readonly iban?: string;
}

export interface MonoJar {
  readonly id: string;
  readonly sendId?: string;
  readonly title: string;
  readonly description?: string;
  readonly currencyCode: number;
  readonly balance: number;
  readonly goal?: number;
}

export interface MonoClientInfo {
  readonly clientId: string;
  readonly name: string;
  readonly webHookUrl?: string;
  readonly permissions?: string;
  readonly accounts?: readonly MonoAccount[];
  readonly jars?: readonly MonoJar[];
}

export interface MonoStatementItem {
  readonly id: string;
  readonly time: number;
  readonly description?: string;
  readonly mcc?: number;
  readonly originalMcc?: number;
  readonly hold?: boolean;
  readonly amount: number;
  readonly operationAmount?: number;
  readonly currencyCode?: number;
  readonly commissionRate?: number;
  readonly cashbackAmount?: number;
  readonly balance?: number;
  readonly comment?: string;
  readonly receiptId?: string;
  readonly invoiceId?: string;
  readonly counterEdrpou?: string;
  readonly counterIban?: string;
  readonly counterName?: string;
}

/** Картка або банка, як її зберігає сервер (bank_accounts). */
export interface BankAccountDraft {
  readonly externalId: string;
  readonly kind: 'card' | 'jar';
  readonly title: string;
  readonly currency: CurrencyCode | null;
  readonly currencyNumeric: number;
  readonly maskedPan: string | null;
  readonly iban: string | null;
  readonly cardType: string | null;
  readonly balanceMinor: number;
}

export interface BankClientDraft {
  readonly clientId: string;
  readonly name: string;
  readonly accounts: readonly BankAccountDraft[];
}

const CARD_TYPES: Readonly<Record<string, string>> = {
  black: 'Чорна картка',
  white: 'Біла картка',
  platinum: 'Platinum',
  iron: 'Iron',
  yellow: 'Дитяча картка',
  fop: 'Рахунок ФОП',
  eAid: 'єПідтримка',
  madeInUkraine: 'Картка «Зроблено в Україні»',
  rebuilding: 'Картка «єВідновлення»',
};

function lastDigits(pan: readonly string[] | undefined): string | null {
  const first = pan?.[0];
  if (!first) return null;
  return first.slice(-4);
}

/** Перелік карток і банок з client-info у формі для сервера. */
export function bankClientFromClientInfo(info: MonoClientInfo): BankClientDraft {
  const accounts: BankAccountDraft[] = [];
  for (const a of info.accounts ?? []) {
    const currency = currencyFromIsoNumeric(a.currencyCode);
    const label = CARD_TYPES[a.type ?? ''] ?? 'Картка';
    const digits = lastDigits(a.maskedPan);
    const curLabel = currencyLabelFromIsoNumeric(a.currencyCode);
    accounts.push({
      externalId: a.id,
      kind: 'card',
      title: `Моно · ${label}${curLabel === 'UAH' ? '' : ` ${curLabel}`}${digits ? ` ·${digits}` : ''}`,
      currency,
      currencyNumeric: a.currencyCode,
      maskedPan: a.maskedPan?.[0] ?? null,
      iban: a.iban ?? null,
      cardType: a.type ?? null,
      balanceMinor: Math.trunc(a.balance),
    });
  }
  for (const j of info.jars ?? []) {
    accounts.push({
      externalId: j.id,
      kind: 'jar',
      title: `Банка «${(j.title || 'Банка').slice(0, 150)}»`,
      currency: currencyFromIsoNumeric(j.currencyCode),
      currencyNumeric: j.currencyCode,
      maskedPan: null,
      iban: null,
      cardType: 'jar',
      balanceMinor: Math.trunc(j.balance),
    });
  }
  return { clientId: info.clientId, name: info.name, accounts };
}

/** Операція у формі, яку приймає private.bank_ingest (snake_case — як у SQL). */
export interface BankItemPayload {
  readonly id: string;
  readonly time: string;
  /** Знакова сума в мінімальних одиницях валюти рахунку: < 0 — витрата, > 0 — надходження. */
  readonly amount: number;
  readonly operation_amount: number | null;
  readonly operation_currency: string | null;
  readonly hold: boolean;
  readonly balance: number | null;
  readonly mcc: number | null;
  readonly description: string | null;
  readonly comment: string | null;
  readonly category_path: CategoryPath | null;
}

function clean(text: string | undefined, max: number): string | null {
  const v = (text ?? '').replace(/\s+/g, ' ').trim();
  return v === '' ? null : v.slice(0, max);
}

export function normalizeStatementItem(item: MonoStatementItem): BankItemPayload {
  const mcc = Number.isInteger(item.mcc) ? (item.mcc ?? null) : null;
  return {
    id: item.id,
    time: new Date(item.time * 1000).toISOString(),
    amount: Math.trunc(item.amount),
    operation_amount: Number.isFinite(item.operationAmount)
      ? Math.trunc(item.operationAmount ?? 0)
      : null,
    operation_currency:
      item.currencyCode === undefined ? null : currencyLabelFromIsoNumeric(item.currencyCode),
    hold: item.hold === true,
    balance: Number.isFinite(item.balance) ? Math.trunc(item.balance ?? 0) : null,
    mcc,
    description: clean(item.description, 500),
    comment: clean(item.comment, 500),
    // MCC-категорія — лише для витрат (для надходжень MCC описує платника, а не покупку)
    category_path: item.amount < 0 ? categoryForMcc(mcc) : null,
  };
}

export function isStatementItem(value: unknown): value is MonoStatementItem {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    v.id.length > 0 &&
    v.id.length <= 100 &&
    typeof v.time === 'number' &&
    Number.isFinite(v.time) &&
    typeof v.amount === 'number' &&
    Number.isFinite(v.amount)
  );
}

/** Тіло POST вебхука: `{ type: 'StatementItem', data: { account, statementItem } }`. */
export function parseWebhookEvent(
  body: unknown,
): { account: string; item: MonoStatementItem } | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { type?: unknown; data?: { account?: unknown; statementItem?: unknown } };
  if (b.type !== 'StatementItem' || !b.data) return null;
  const account = b.data.account;
  if (typeof account !== 'string' || account.length === 0 || account.length > 100) return null;
  if (!isStatementItem(b.data.statementItem)) return null;
  return { account, item: b.data.statementItem };
}

/** Вигляд токена: моно видає ~44 символи base64url. Тільки базова перевірка, решту скаже API. */
export function looksLikeMonobankToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{20,200}$/.test(token.trim());
}

export interface StatementWindow {
  /** unix-секунди */
  readonly from: number;
  readonly to: number;
}

const toSec = (iso: string | Date) => Math.floor(new Date(iso).getTime() / 1000);

/** Наступне вікно імпорту: від курсора назад, не більше 31 доби і не раніше from_at. */
export function nextStatementWindow(
  fromAt: string | Date,
  cursorAt: string | Date,
): StatementWindow {
  const to = toSec(cursorAt);
  const from = Math.max(toSec(fromAt), to - STATEMENT_WINDOW_SEC);
  return { from, to };
}

/**
 * Куди зсунути курсор після відповіді: якщо прийшло рівно 500 операцій — моно обрізав
 * вікно, тож наступний запит до часу найстаршої з них (повтори відсіє ідемпотентність).
 */
export function advanceStatementCursor(
  window: StatementWindow,
  fromAt: string | Date,
  items: readonly MonoStatementItem[],
): { cursorAt: string; done: boolean } {
  let cursor = window.from;
  if (items.length >= STATEMENT_PAGE_LIMIT) {
    const oldest = Math.min(...items.map((i) => i.time));
    // захист від зациклення: якщо всі 500 в одну секунду — йдемо на секунду раніше
    cursor = oldest >= window.to ? window.to - 1 : oldest;
  }
  const done = cursor <= toSec(fromAt);
  return { cursorAt: new Date(cursor * 1000).toISOString(), done };
}

/** Частка виконаного імпорту 0…1 (імпорт іде від to_at назад до from_at). */
export function importProgress(job: {
  readonly fromAt: string;
  readonly toAt: string;
  readonly cursorAt: string;
  readonly status: string;
}): number {
  if (job.status === 'done') return 1;
  const total = toSec(job.toAt) - toSec(job.fromAt);
  if (total <= 0) return 1;
  const done = toSec(job.toAt) - toSec(job.cursorAt);
  return Math.min(1, Math.max(0, done / total));
}

/** Скільки хвилин орієнтовно лишилось: одне вікно (≤ 31 доба) на хвилину на підключення. */
export function importEtaMinutes(
  jobs: readonly { readonly fromAt: string; readonly cursorAt: string; readonly status: string }[],
): number {
  let windows = 0;
  for (const j of jobs) {
    if (j.status !== 'queued' && j.status !== 'running') continue;
    const left = toSec(j.cursorAt) - toSec(j.fromAt);
    if (left > 0) windows += Math.ceil(left / STATEMENT_WINDOW_SEC);
  }
  return windows;
}
