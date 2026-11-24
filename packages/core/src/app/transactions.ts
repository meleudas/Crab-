import { createFxRateSnapshot, InvalidFxRateError } from '../money/fx.js';
import { type Money, isPositive } from '../money/money.js';
import { MoneyParseError, parseMoney } from '../money/parse.js';
import { type InstantInput, instantToISO, now, toInstant } from '../time/instant.js';
import {
  type LocalDate,
  instantAtLocalTime,
  localDateOf,
  parseLocalDate,
} from '../time/local-date.js';
import { type HouseholdMonth, householdMonthByKey, householdMonthOf } from '../time/period.js';
import { categoryWithDescendants } from './categories.js';
import { NotFoundError, ValidationError } from './errors.js';
import type {
  Account,
  Category,
  Household,
  Transaction,
  TransactionSource,
  TransactionType,
} from './model.js';
import type { FinanceRepository, TransactionFilter, TransactionPatchRecord } from './ports.js';
import { type PeriodSummary, summarizePeriod } from './summary.js';

export interface TransactionInput {
  householdId: string;
  accountId: string;
  type: TransactionType;
  /** Money або рядок користувача (`65,50`, `1 250 грн`). Сума завжди додатна; знак — у type. */
  amount: Money | string;
  /** Точний момент (бот: момент повідомлення). */
  occurredAt?: InstantInput;
  /** Лише дата (web-форма): момент = 12:00 цього дня в таймзоні household, або «зараз» для сьогодні. */
  localDate?: LocalDate | string;
  categoryId?: string | null;
  merchant?: string | null;
  note?: string | null;
  isShared?: boolean;
  source?: TransactionSource;
  rawInput?: string | null;
  idempotencyKey?: string | null;
  /** Ручний курс (quote за 1 base) для рахунку не в базовій валюті. */
  fxRate?: string | null;
}

export type TransactionUpdate = Partial<
  Omit<TransactionInput, 'householdId' | 'source' | 'rawInput' | 'idempotencyKey'>
>;

export interface TransactionListQuery {
  householdId: string;
  /** Ключ бюджетного місяця `YYYY-MM` (за замовчуванням — поточний). */
  monthKey?: string;
  /** Або довільний період [from, to). */
  from?: LocalDate;
  to?: LocalDate;
  accountId?: string;
  /** Категорія разом з підкатегоріями. */
  categoryId?: string;
  isShared?: boolean;
  type?: TransactionType;
}

const MAX_MERCHANT = 200;
const MAX_NOTE = 500;

function cleanText(value: string | null | undefined, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  const v = value.trim().replace(/\s+/g, ' ');
  if (v.length > max) throw new ValidationError(field, 'too_long');
  return v === '' ? null : v;
}

function parseAmount(amount: Money | string, account: Account): Money {
  let m: Money;
  if (typeof amount === 'string') {
    try {
      m = parseMoney(amount, { defaultCurrency: account.currency });
    } catch (error) {
      if (error instanceof MoneyParseError)
        throw new ValidationError('amount', error.reason.toLowerCase());
      throw error;
    }
  } else {
    m = amount;
  }
  if (m.currency !== account.currency) throw new ValidationError('amount', 'currency_mismatch');
  if (!isPositive(m)) throw new ValidationError('amount', 'not_positive');
  return m;
}

function validateRate(rate: string, account: Account, household: Household): string {
  try {
    return createFxRateSnapshot({
      base: account.currency,
      quote: household.settings.baseCurrency,
      rate,
      asOf: 'manual',
    }).rate;
  } catch (error) {
    if (error instanceof InvalidFxRateError) throw new ValidationError('fxRate', 'invalid');
    throw error;
  }
}

function resolveWhen(
  input: { occurredAt?: InstantInput; localDate?: LocalDate | string },
  household: Household,
  at: InstantInput,
): { occurredAt: string; localDate: LocalDate } {
  const tz = household.settings.timeZone;
  if (input.occurredAt !== undefined) {
    let instant;
    try {
      instant = toInstant(input.occurredAt);
    } catch {
      throw new ValidationError('occurredAt', 'invalid');
    }
    return { occurredAt: instant.toString(), localDate: localDateOf(instant, tz) };
  }
  const today = localDateOf(at, tz);
  if (input.localDate === undefined) return { occurredAt: instantToISO(at), localDate: today };
  let date: LocalDate;
  try {
    date = parseLocalDate(input.localDate);
  } catch {
    throw new ValidationError('localDate', 'invalid');
  }
  return {
    occurredAt:
      date === today ? instantToISO(at) : instantAtLocalTime(date, '12:00', tz).toString(),
    localDate: date,
  };
}

function checkCategory(
  categories: readonly Category[],
  categoryId: string,
  type: TransactionType,
): void {
  const cat = categories.find((c) => c.id === categoryId);
  if (!cat || cat.archived) throw new ValidationError('categoryId', 'not_found');
  if (cat.kind !== type) throw new ValidationError('categoryId', 'kind_mismatch');
}

/**
 * Прикладний сервіс транзакцій: спільний для web і бота. Валідує ввід доменом (гроші, дати,
 * таймзона household, категорії), а запис робить через RPC (порт), де БД підставляє FX і пише аудит.
 */
export function createTransactionService(repo: FinanceRepository, clock: () => InstantInput = now) {
  async function context(householdId: string) {
    const [households, accounts, categories] = await Promise.all([
      repo.listHouseholds(),
      repo.listAccounts(householdId),
      repo.listCategories(householdId),
    ]);
    const household = households.find((h) => h.id === householdId && h.deletedAt === null);
    if (!household) throw new NotFoundError('Household not found');
    return { household, accounts, categories };
  }

  function findAccount(accounts: readonly Account[], id: string): Account {
    const account = accounts.find((a) => a.id === id);
    if (!account || account.archived) throw new ValidationError('accountId', 'not_found');
    return account;
  }

  function periodOf(
    household: Household,
    query: { monthKey?: string; from?: LocalDate; to?: LocalDate },
  ): {
    from: LocalDate;
    to: LocalDate;
    month: HouseholdMonth | null;
  } {
    if (query.from !== undefined && query.to !== undefined) {
      if (query.from >= query.to) throw new ValidationError('to', 'before_from');
      return { from: query.from, to: query.to, month: null };
    }
    const startDay = household.settings.monthStartDay;
    let month: HouseholdMonth;
    try {
      month = query.monthKey
        ? householdMonthByKey(query.monthKey, startDay)
        : householdMonthOf(localDateOf(clock(), household.settings.timeZone), startDay);
    } catch {
      throw new ValidationError('monthKey', 'invalid');
    }
    return { from: month.start, to: month.end, month };
  }

  return {
    async create(input: TransactionInput): Promise<Transaction> {
      const { household, accounts, categories } = await context(input.householdId);
      const account = findAccount(accounts, input.accountId);
      const amount = parseAmount(input.amount, account);
      if (input.categoryId) checkCategory(categories, input.categoryId, input.type);
      const when = resolveWhen(input, household, clock());
      const fxRate =
        input.fxRate && account.currency !== household.settings.baseCurrency
          ? validateRate(input.fxRate, account, household)
          : null;
      return repo.createTransaction({
        householdId: household.id,
        accountId: account.id,
        type: input.type,
        amountMinor: amount.amount,
        occurredAt: when.occurredAt,
        localDate: when.localDate,
        categoryId: input.categoryId ?? null,
        merchant: cleanText(input.merchant, 'merchant', MAX_MERCHANT),
        note: cleanText(input.note, 'note', MAX_NOTE),
        isShared: input.isShared ?? true,
        source: input.source ?? 'manual',
        rawInput: input.rawInput ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        fxRate,
      });
    },

    async update(transactionId: string, input: TransactionUpdate): Promise<Transaction> {
      const current = await repo.getTransaction(transactionId);
      if (current?.deletedAt !== null) throw new NotFoundError('Transaction not found');
      const { household, accounts, categories } = await context(current.householdId);
      const account = findAccount(accounts, input.accountId ?? current.accountId);
      const type = input.type ?? current.type;
      const patch: TransactionPatchRecord = {};
      if (input.accountId !== undefined && input.accountId !== current.accountId)
        patch.accountId = account.id;
      if (input.type !== undefined) patch.type = input.type;
      if (input.amount !== undefined) patch.amountMinor = parseAmount(input.amount, account).amount;
      else if (patch.accountId && account.currency !== current.amount.currency) {
        throw new ValidationError('amount', 'currency_mismatch');
      }
      if (input.occurredAt !== undefined || input.localDate !== undefined) {
        const when = resolveWhen(input, household, clock());
        patch.occurredAt = when.occurredAt;
        patch.localDate = when.localDate;
      }
      if (input.categoryId !== undefined) {
        if (input.categoryId !== null) checkCategory(categories, input.categoryId, type);
        patch.categoryId = input.categoryId;
      } else if (input.type !== undefined && current.categoryId) {
        // Зміна типу без нової категорії: стара категорія іншого kind стає недійсною.
        const cat = categories.find((c) => c.id === current.categoryId);
        if (cat && cat.kind !== type) patch.categoryId = null;
      }
      if (input.merchant !== undefined)
        patch.merchant = cleanText(input.merchant, 'merchant', MAX_MERCHANT);
      if (input.note !== undefined) patch.note = cleanText(input.note, 'note', MAX_NOTE);
      if (input.isShared !== undefined) patch.isShared = input.isShared;
      if (input.fxRate && account.currency !== household.settings.baseCurrency) {
        patch.fxRate = validateRate(input.fxRate, account, household);
      }
      return repo.updateTransaction(transactionId, patch);
    },

    remove: (transactionId: string) => repo.deleteTransaction(transactionId),
    undo: (transactionId: string) => repo.undoTransaction(transactionId),
    undoLast: (householdId: string) => repo.undoLastAction(householdId),

    async list(query: TransactionListQuery): Promise<{
      from: LocalDate;
      to: LocalDate;
      month: HouseholdMonth | null;
      items: Transaction[];
    }> {
      const { household, categories } = await context(query.householdId);
      const period = periodOf(household, query);
      const filter: TransactionFilter = {
        householdId: household.id,
        from: period.from,
        to: period.to,
      };
      if (query.accountId) filter.accountId = query.accountId;
      if (query.categoryId)
        filter.categoryIds = categoryWithDescendants(categories, query.categoryId);
      if (query.isShared !== undefined) filter.isShared = query.isShared;
      if (query.type) filter.type = query.type;
      return { ...period, items: await repo.listTransactions(filter) };
    },

    /** Зведення бюджетного місяця: income / expense / net і розріз по категоріях (рахує БД). */
    async summary(
      query: Omit<TransactionListQuery, 'categoryId' | 'type'>,
    ): Promise<PeriodSummary & { from: LocalDate; to: LocalDate }> {
      const { household, categories } = await context(query.householdId);
      const period = periodOf(household, query);
      const rows = await repo.periodTotals({
        householdId: household.id,
        from: period.from,
        to: period.to,
        ...(query.accountId ? { accountId: query.accountId } : {}),
        ...(query.isShared !== undefined ? { isShared: query.isShared } : {}),
      });
      return {
        from: period.from,
        to: period.to,
        ...summarizePeriod(rows, categories, household.settings.baseCurrency),
      };
    },
  };
}

export type TransactionService = ReturnType<typeof createTransactionService>;
