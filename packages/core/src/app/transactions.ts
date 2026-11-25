import type { Money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import type { LocalDate } from '../time/local-date.js';
import { type HouseholdMonth, previousHouseholdMonth } from '../time/period.js';
import { categoryWithDescendants } from './categories.js';
import { NotFoundError, ValidationError } from './errors.js';
import type {
  Account,
  Category,
  Household,
  Transaction,
  TransactionSource,
  TransactionType,
  UndoneEntry,
} from './model.js';
import type { FinanceRepository, TransactionFilter, TransactionPatchRecord } from './ports.js';
import {
  type PeriodQuery,
  cleanText,
  findActiveAccount,
  parsePositiveAmount,
  resolvePeriod,
  resolveWhen,
  validateRate,
} from './shared.js';
import {
  type PeriodComparison,
  type PeriodSummary,
  comparePeriods,
  summarizePeriod,
} from './summary.js';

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

  const findAccount = (accounts: readonly Account[], id: string) => findActiveAccount(accounts, id);
  const periodOf = (household: Household, query: PeriodQuery) =>
    resolvePeriod(household, query, clock());
  const parseAmount = (amount: Money | string, account: Account) =>
    parsePositiveAmount(amount, account.currency);

  return {
    async create(input: TransactionInput): Promise<Transaction> {
      const { household, accounts, categories } = await context(input.householdId);
      const account = findAccount(accounts, input.accountId);
      const amount = parseAmount(input.amount, account);
      if (input.categoryId) checkCategory(categories, input.categoryId, input.type);
      const when = resolveWhen(input, household, clock());
      const fxRate =
        input.fxRate && account.currency !== household.settings.baseCurrency
          ? validateRate(input.fxRate, account.currency, household.settings.baseCurrency)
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
        patch.fxRate = validateRate(
          input.fxRate,
          account.currency,
          household.settings.baseCurrency,
        );
      }
      return repo.updateTransaction(transactionId, patch);
    },

    remove: (transactionId: string) => repo.deleteTransaction(transactionId),
    undo: (transactionId: string) => repo.undoTransaction(transactionId),
    undoLast: (householdId: string) => repo.undoLastAction(householdId),

    /** /undo бота: моя остання дія з транзакцією або переказом (рішення фази 4). */
    async undoLastEntry(householdId: string): Promise<UndoneEntry> {
      const { entityType, entityId } = await repo.undoLastEntry(householdId);
      if (entityType === 'receipt') {
        const receipt = await repo.getReceipt(entityId);
        if (!receipt) throw new NotFoundError('Receipt not found');
        return {
          kind: 'receipt',
          receipt,
          transactions: await repo.transactionsOfReceipt(entityId),
        };
      }
      if (entityType === 'transfer') {
        const transfer = await repo.getTransfer(entityId);
        if (!transfer) throw new NotFoundError('Transfer not found');
        return { kind: 'transfer', transfer };
      }
      const transaction = await repo.getTransaction(entityId);
      if (!transaction) throw new NotFoundError('Transaction not found');
      return { kind: 'transaction', transaction };
    },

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

    /**
     * Порівняння бюджетного місяця з попереднім: доходи, витрати, різниця і витрати
     * за категоріями (обидва зведення рахує БД).
     */
    async compare(
      query: Omit<TransactionListQuery, 'categoryId' | 'type' | 'from' | 'to'>,
    ): Promise<
      PeriodComparison & {
        month: HouseholdMonth;
        previousMonth: HouseholdMonth;
        current: PeriodSummary;
        previous: PeriodSummary;
      }
    > {
      const { household, categories } = await context(query.householdId);
      const { month } = periodOf(household, query.monthKey ? { monthKey: query.monthKey } : {});
      if (!month) throw new ValidationError('monthKey', 'invalid');
      const previousMonth = previousHouseholdMonth(month, household.settings.monthStartDay);
      const extra = {
        ...(query.accountId ? { accountId: query.accountId } : {}),
        ...(query.isShared !== undefined ? { isShared: query.isShared } : {}),
      };
      const [curRows, prevRows] = await Promise.all([
        repo.periodTotals({
          householdId: household.id,
          from: month.start,
          to: month.end,
          ...extra,
        }),
        repo.periodTotals({
          householdId: household.id,
          from: previousMonth.start,
          to: previousMonth.end,
          ...extra,
        }),
      ]);
      const base = household.settings.baseCurrency;
      const current = summarizePeriod(curRows, categories, base);
      const previous = summarizePeriod(prevRows, categories, base);
      return { month, previousMonth, current, previous, ...comparePeriods(current, previous) };
    },
  };
}

export type TransactionService = ReturnType<typeof createTransactionService>;
