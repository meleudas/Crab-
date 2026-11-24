import { type Money, money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import { type LocalDate, addDays, localDateOf, parseLocalDate } from '../time/local-date.js';
import { NotFoundError, ValidationError } from './errors.js';
import type {
  RecurringFrequency,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
  TransactionType,
} from './model.js';
import type { FinanceRepository, RecurringPaymentPatchRecord } from './ports.js';
import { type PriceChange, detectPriceChanges } from './price-changes.js';
import { cleanText, findActiveAccount, loadHousehold, parsePositiveAmount } from './shared.js';

export const RECURRING_FREQUENCIES: readonly RecurringFrequency[] = ['weekly', 'monthly', 'yearly'];

/** Скільки днів історії переглядаємо для змін цін (річні підписки — понад рік). */
export const PRICE_LOOKBACK_DAYS = 400;

export interface RecurringInput {
  householdId: string;
  name: string;
  amount: Money | string;
  accountId: string;
  type?: TransactionType;
  categoryId?: string | null;
  merchant?: string | null;
  frequency: RecurringFrequency;
  intervalCount?: number;
  /** Дата першого (або наступного) платежу. */
  startDate: LocalDate | string;
  remind?: boolean;
  isShared?: boolean;
}

export type RecurringUpdate = Partial<Omit<RecurringInput, 'householdId'>> & { active?: boolean };

/** Платіж у найближчому періоді (зарезервовано в бюджеті). */
export interface UpcomingPayment {
  readonly payment: RecurringPayment;
  /** Є випадок, що чекає «Записати»/«Пропустити»; null — дата ще не настала. */
  readonly occurrenceId: string | null;
  readonly dueDate: LocalDate;
  readonly amount: Money;
  /** У базовій валюті; null — немає курсу. */
  readonly baseAmount: Money | null;
}

export interface PendingOccurrence {
  readonly occurrence: RecurringOccurrence;
  readonly payment: RecurringPayment;
}

/** Регулярні платежі (SPEC M8): розклад, нагадування, резерв бюджету, зміни цін. */
export function createRecurringService(repo: FinanceRepository, clock: () => InstantInput = now) {
  function checkName(value: string): string {
    const v = cleanText(value, 'name', 80);
    if (!v) throw new ValidationError('name', 'required');
    return v;
  }
  function checkInterval(value: number | undefined): number {
    const v = value ?? 1;
    if (!Number.isInteger(v) || v < 1 || v > 12)
      throw new ValidationError('intervalCount', 'invalid');
    return v;
  }
  function checkFrequency(value: string): RecurringFrequency {
    const f = RECURRING_FREQUENCIES.find((x) => x === value);
    if (!f) throw new ValidationError('frequency', 'invalid');
    return f;
  }
  function checkDate(value: LocalDate | string, field: string): LocalDate {
    try {
      return parseLocalDate(value);
    } catch {
      throw new ValidationError(field, 'invalid');
    }
  }
  async function checkCategory(
    householdId: string,
    categoryId: string | null | undefined,
    type: TransactionType,
  ): Promise<string | null> {
    if (!categoryId) return null;
    const c = (await repo.listCategories(householdId)).find((x) => x.id === categoryId);
    if (!c || c.archived) throw new ValidationError('categoryId', 'not_found');
    if (c.kind !== type) throw new ValidationError('categoryId', 'kind');
    return c.id;
  }
  async function findPayment(householdId: string, id: string): Promise<RecurringPayment> {
    const p = (await repo.listRecurringPayments(householdId)).find((x) => x.id === id);
    if (!p) throw new NotFoundError('Recurring payment not found');
    return p;
  }

  async function upcoming(query: {
    householdId: string;
    from?: LocalDate;
    days?: number;
  }): Promise<UpcomingPayment[]> {
    const household = await loadHousehold(repo, query.householdId);
    const base = household.settings.baseCurrency;
    const from = query.from ?? localDateOf(clock(), household.settings.timeZone);
    const [rows, payments] = await Promise.all([
      repo.recurringCommitments({
        householdId: household.id,
        from,
        to: addDays(from, query.days ?? 30),
      }),
      repo.listRecurringPayments(household.id),
    ]);
    const byId = new Map(payments.map((p) => [p.id, p]));
    return rows.flatMap((r) => {
      const payment = byId.get(r.paymentId);
      if (!payment) return [];
      return [
        {
          payment,
          occurrenceId: r.occurrenceId,
          dueDate: r.dueDate,
          amount: money(r.amountMinor, r.currency),
          baseAmount: r.baseAmountMinor === null ? null : money(r.baseAmountMinor, base),
        },
      ];
    });
  }

  return {
    list: (householdId: string) => repo.listRecurringPayments(householdId),

    async create(input: RecurringInput): Promise<RecurringPayment> {
      const household = await loadHousehold(repo, input.householdId);
      const account = findActiveAccount(await repo.listAccounts(household.id), input.accountId);
      const type = input.type ?? 'expense';
      return repo.createRecurringPayment({
        householdId: household.id,
        name: checkName(input.name),
        type,
        amountMinor: parsePositiveAmount(input.amount, account.currency).amount,
        accountId: account.id,
        categoryId: await checkCategory(household.id, input.categoryId, type),
        merchant: cleanText(input.merchant, 'merchant', 80),
        frequency: checkFrequency(input.frequency),
        intervalCount: checkInterval(input.intervalCount),
        anchorDate: checkDate(input.startDate, 'startDate'),
        remind: input.remind ?? true,
        isShared: input.isShared ?? true,
      });
    },

    async update(householdId: string, id: string, patch: RecurringUpdate) {
      const current = await findPayment(householdId, id);
      const rec: RecurringPaymentPatchRecord = {};
      const accounts = await repo.listAccounts(householdId);
      const accountId = patch.accountId ?? current.accountId;
      const account =
        patch.accountId !== undefined
          ? findActiveAccount(accounts, patch.accountId)
          : accounts.find((a) => a.id === accountId);
      if (!account) throw new ValidationError('accountId', 'not_found');
      const type = patch.type ?? current.type;
      if (patch.name !== undefined) rec.name = checkName(patch.name);
      if (patch.type !== undefined) rec.type = patch.type;
      if (patch.accountId !== undefined) rec.accountId = account.id;
      if (patch.amount !== undefined)
        rec.amountMinor = parsePositiveAmount(patch.amount, account.currency).amount;
      else if (account.currency !== current.amount.currency)
        throw new ValidationError('amount', 'currency_mismatch');
      if (patch.categoryId !== undefined || patch.type !== undefined)
        rec.categoryId = await checkCategory(
          householdId,
          patch.categoryId !== undefined ? patch.categoryId : current.categoryId,
          type,
        );
      if (patch.merchant !== undefined) rec.merchant = cleanText(patch.merchant, 'merchant', 80);
      if (patch.frequency !== undefined) rec.frequency = checkFrequency(patch.frequency);
      if (patch.intervalCount !== undefined) rec.intervalCount = checkInterval(patch.intervalCount);
      if (patch.startDate !== undefined) rec.anchorDate = checkDate(patch.startDate, 'startDate');
      if (patch.remind !== undefined) rec.remind = patch.remind;
      if (patch.isShared !== undefined) rec.isShared = patch.isShared;
      if (patch.active !== undefined) rec.active = patch.active;
      return repo.updateRecurringPayment(id, rec);
    },

    async remove(id: string): Promise<void> {
      await repo.deleteRecurringPayment(id);
    },

    /** Випадки, що чекають «Записати» / «Пропустити» (від старіших). */
    async pending(householdId: string): Promise<PendingOccurrence[]> {
      const [occurrences, payments] = await Promise.all([
        repo.listRecurringOccurrences({ householdId, status: 'pending' }),
        repo.listRecurringPayments(householdId),
      ]);
      const byId = new Map(payments.map((p) => [p.id, p]));
      return occurrences
        .flatMap((o) => {
          const payment = byId.get(o.paymentId);
          return payment ? [{ occurrence: o, payment }] : [];
        })
        .sort((a, b) => a.occurrence.dueDate.localeCompare(b.occurrence.dueDate));
    },

    history: (householdId: string, paymentId: string) =>
      repo.listRecurringOccurrences({ householdId, paymentId, limit: 24 }),

    async record(input: {
      occurrenceId: string;
      amount?: Money;
      localDate?: LocalDate;
      accountId?: string;
    }): Promise<Transaction> {
      if (input.amount !== undefined && input.amount.amount <= 0n)
        throw new ValidationError('amount', 'not_positive');
      return repo.recordRecurringOccurrence({
        occurrenceId: input.occurrenceId,
        ...(input.amount !== undefined ? { amountMinor: input.amount.amount } : {}),
        ...(input.localDate !== undefined ? { localDate: input.localDate } : {}),
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      });
    },

    async skip(occurrenceId: string): Promise<void> {
      await repo.skipRecurringOccurrence(occurrenceId);
    },

    upcoming,

    /**
     * Зміни ціни підписок за транзакціями (рішення фази 7, п. 4). `since` — лише зміни з цієї
     * дати (push після нової витрати, дайджест за тиждень).
     */
    async priceChanges(query: { householdId: string; since?: LocalDate }): Promise<PriceChange[]> {
      const household = await loadHousehold(repo, query.householdId);
      const today = localDateOf(clock(), household.settings.timeZone);
      const [transactions, payments] = await Promise.all([
        repo.listTransactions({
          householdId: household.id,
          from: addDays(today, -PRICE_LOOKBACK_DAYS),
          to: addDays(today, 1),
          type: 'expense',
          limit: 5000,
        }),
        repo.listRecurringPayments(household.id),
      ]);
      const since = query.since;
      return detectPriceChanges(transactions, payments).filter(
        (c) => since === undefined || c.changedOn >= since,
      );
    },
  };
}

export type RecurringService = ReturnType<typeof createRecurringService>;
