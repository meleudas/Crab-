import type { CurrencyCode } from '../money/currency.js';
import { money } from '../money/money.js';
import { type InstantInput, instantToISO } from '../time/instant.js';
import { type LocalDate, localDateOf } from '../time/local-date.js';
import { ConfirmationError, ConflictError, NotFoundError, ValidationError } from './errors.js';
import type {
  Account,
  Category,
  GoalContributionRow,
  GoalRow,
  Household,
  RecurringCommitmentRow,
  RecurringOccurrence,
  RecurringPayment,
  Transaction,
} from './model.js';
import type { FinanceRepository, NewTransactionRecord } from './ports.js';
import { firstSeqOnOrAfter, recurringDate, recurringDatesBetween } from './schedule.js';

type PlanningMethods = Pick<
  FinanceRepository,
  | 'listGoals'
  | 'createGoal'
  | 'updateGoal'
  | 'deleteGoal'
  | 'listGoalContributions'
  | 'addGoalContribution'
  | 'deleteGoalContribution'
  | 'listRecurringPayments'
  | 'createRecurringPayment'
  | 'updateRecurringPayment'
  | 'deleteRecurringPayment'
  | 'listRecurringOccurrences'
  | 'recordRecurringOccurrence'
  | 'skipRecurringOccurrence'
  | 'recurringCommitments'
>;

interface StoredPayment extends RecurringPayment {
  readonly nextSeq: number;
}

interface StoredOccurrence extends RecurringOccurrence {
  readonly seq: number;
}

/**
 * Фаза 7 у памʼяті: цілі, регулярні платежі, випадки й резерв бюджету — як у міграції
 * 20261124230000 (розклад від anchor, автозакриття ручною оплатою ±7 днів, ідемпотентне
 * «Записати»). RLS не імітується.
 */
export function createMemoryPlanning(ctx: {
  userId: string;
  clock: () => InstantInput;
  household(hid: string): Household;
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  createTransaction(input: NewTransactionRecord): Promise<Transaction>;
  /** Сума в базовій валюті або null (немає курсу). */
  toBase(amountMinor: bigint, currency: CurrencyCode, base: CurrencyCode): bigint | null;
  id(prefix: string): string;
}) {
  const goals: Omit<GoalRow, 'savedMinor' | 'contributions' | 'lastContributionOn'>[] = [];
  const contributions: GoalContributionRow[] = [];
  const payments: StoredPayment[] = [];
  const occurrences: StoredOccurrence[] = [];
  const createdAt = () => instantToISO(ctx.clock());
  const todayOf = (hid: string) => localDateOf(ctx.clock(), ctx.household(hid).settings.timeZone);

  function goalRow(g: (typeof goals)[number]): GoalRow {
    const own = contributions.filter((c) => c.goalId === g.id);
    return {
      ...g,
      savedMinor: own.reduce((acc, c) => acc + c.amountMinor, 0n),
      contributions: own.length,
      lastContributionOn:
        own
          .map((c) => c.localDate)
          .sort()
          .at(-1) ?? null,
    };
  }

  function findGoal(id: string) {
    const g = goals.find((x) => x.id === id);
    if (!g) throw new NotFoundError('Goal not found');
    return g;
  }

  function findPayment(id: string): StoredPayment {
    const p = payments.find((x) => x.id === id);
    if (!p) throw new NotFoundError('Recurring payment not found');
    return p;
  }

  function withSchedule(p: StoredPayment, reset: boolean): StoredPayment {
    const nextSeq = reset
      ? firstSeqOnOrAfter(p.anchorDate, p.frequency, p.intervalCount, todayOf(p.householdId))
      : p.nextSeq;
    return {
      ...p,
      nextSeq,
      nextDue: recurringDate(p.anchorDate, p.frequency, p.intervalCount, nextSeq),
    };
  }

  function validateCategory(categoryId: string | null, type: Transaction['type']) {
    if (categoryId === null) return;
    const c = ctx.categories.find((x) => x.id === categoryId);
    if (!c || c.archived || c.kind !== type) throw new ValidationError('categoryId', 'kind');
  }

  function publicPayment(p: StoredPayment): RecurringPayment {
    // лишнє поле nextSeq не заважає (тестовий дублер)
    const out: RecurringPayment = { ...p };
    return out;
  }
  function publicOccurrence(o: StoredOccurrence): RecurringOccurrence {
    const out: RecurringOccurrence = { ...o };
    return out;
  }

  const methods: PlanningMethods = {
    listGoals: (hid) =>
      Promise.resolve(
        goals
          .filter((g) => g.householdId === hid)
          .map(goalRow)
          .sort(
            (a, b) =>
              Number(a.archivedAt !== null) - Number(b.archivedAt !== null) ||
              a.priority - b.priority,
          ),
      ),
    createGoal(input) {
      ctx.household(input.householdId);
      const g = {
        id: ctx.id('goal'),
        householdId: input.householdId,
        userId: ctx.userId,
        name: input.name.trim(),
        targetMinor: input.targetMinor,
        deadline: input.deadline,
        accountId: input.accountId,
        priority: input.priority,
        isShared: input.isShared,
        archivedAt: null,
        createdAt: createdAt(),
      };
      goals.push(g);
      return Promise.resolve(goalRow(g));
    },
    updateGoal(id, patch) {
      const g = findGoal(id);
      const next = {
        ...g,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.targetMinor !== undefined ? { targetMinor: patch.targetMinor } : {}),
        ...(patch.deadline !== undefined ? { deadline: patch.deadline } : {}),
        ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.isShared !== undefined ? { isShared: patch.isShared } : {}),
        ...(patch.archived !== undefined
          ? { archivedAt: patch.archived ? createdAt() : null }
          : {}),
      };
      goals[goals.indexOf(g)] = next;
      return Promise.resolve(goalRow(next));
    },
    deleteGoal(id) {
      const g = findGoal(id);
      if (contributions.some((c) => c.goalId === id)) throw new ConfirmationError('required');
      goals.splice(goals.indexOf(g), 1);
      return Promise.resolve();
    },
    listGoalContributions: (goalId) =>
      Promise.resolve(
        contributions
          .filter((c) => c.goalId === goalId)
          .sort((a, b) => b.localDate.localeCompare(a.localDate)),
      ),
    addGoalContribution(input) {
      const g = findGoal(input.goalId);
      if (g.archivedAt !== null) throw new ValidationError('goalId', 'archived');
      if (input.amountMinor === 0n) throw new ValidationError('amount', 'not_positive');
      const c: GoalContributionRow = {
        id: ctx.id('gc'),
        householdId: input.householdId,
        goalId: input.goalId,
        userId: ctx.userId,
        amountMinor: input.amountMinor,
        localDate: input.localDate,
        note: input.note,
        createdAt: createdAt(),
      };
      contributions.push(c);
      return Promise.resolve(c);
    },
    deleteGoalContribution(id) {
      const i = contributions.findIndex((c) => c.id === id);
      if (i < 0) throw new NotFoundError('Contribution not found');
      contributions.splice(i, 1);
      return Promise.resolve();
    },

    listRecurringPayments: (hid) =>
      Promise.resolve(payments.filter((p) => p.householdId === hid).map(publicPayment)),
    createRecurringPayment(input) {
      ctx.household(input.householdId);
      const acc = ctx.accounts.find((a) => a.id === input.accountId);
      if (!acc) throw new NotFoundError('Account not found');
      validateCategory(input.categoryId, input.type);
      const p = withSchedule(
        {
          id: ctx.id('rp'),
          householdId: input.householdId,
          userId: ctx.userId,
          name: input.name.trim(),
          type: input.type,
          amount: money(input.amountMinor, acc.currency),
          accountId: acc.id,
          categoryId: input.categoryId,
          merchant: input.merchant,
          frequency: input.frequency,
          intervalCount: input.intervalCount,
          anchorDate: input.anchorDate,
          nextDue: input.anchorDate,
          nextSeq: 0,
          remind: input.remind,
          isShared: input.isShared,
          active: true,
          createdAt: createdAt(),
        },
        true,
      );
      payments.push(p);
      return Promise.resolve(publicPayment(p));
    },
    updateRecurringPayment(id, patch) {
      const p = findPayment(id);
      const acc = ctx.accounts.find((a) => a.id === (patch.accountId ?? p.accountId));
      if (!acc) throw new NotFoundError('Account not found');
      const type = patch.type ?? p.type;
      const categoryId = patch.categoryId !== undefined ? patch.categoryId : p.categoryId;
      validateCategory(categoryId, type);
      const reset =
        (patch.anchorDate !== undefined && patch.anchorDate !== p.anchorDate) ||
        (patch.frequency !== undefined && patch.frequency !== p.frequency) ||
        (patch.intervalCount !== undefined && patch.intervalCount !== p.intervalCount);
      const next = withSchedule(
        {
          ...p,
          name: patch.name ?? p.name,
          type,
          amount: money(patch.amountMinor ?? p.amount.amount, acc.currency),
          accountId: acc.id,
          categoryId,
          merchant: patch.merchant !== undefined ? patch.merchant : p.merchant,
          frequency: patch.frequency ?? p.frequency,
          intervalCount: patch.intervalCount ?? p.intervalCount,
          anchorDate: patch.anchorDate ?? p.anchorDate,
          remind: patch.remind ?? p.remind,
          isShared: patch.isShared ?? p.isShared,
          active: patch.active ?? p.active,
        },
        reset,
      );
      payments[payments.indexOf(p)] = next;
      return Promise.resolve(publicPayment(next));
    },
    deleteRecurringPayment(id) {
      const p = findPayment(id);
      payments.splice(payments.indexOf(p), 1);
      for (let i = occurrences.length - 1; i >= 0; i -= 1)
        if (occurrences[i]?.paymentId === id) occurrences.splice(i, 1);
      return Promise.resolve();
    },
    listRecurringOccurrences: (filter) =>
      Promise.resolve(
        occurrences
          .filter(
            (o) =>
              o.householdId === filter.householdId &&
              (filter.status === undefined || o.status === filter.status) &&
              (filter.paymentId === undefined || o.paymentId === filter.paymentId),
          )
          .sort((a, b) => b.dueDate.localeCompare(a.dueDate))
          .slice(0, filter.limit ?? 200)
          .map(publicOccurrence),
      ),
    async recordRecurringOccurrence(input) {
      const o = occurrences.find((x) => x.id === input.occurrenceId);
      if (!o) throw new NotFoundError('Occurrence not found');
      if (o.status === 'recorded' && o.transactionId) {
        const tx = ctx.transactions.find((t) => t.id === o.transactionId);
        if (tx) return tx;
      }
      if (o.status !== 'pending') throw new ConflictError('Occurrence is already resolved');
      const p = findPayment(o.paymentId);
      const tx = await ctx.createTransaction({
        householdId: o.householdId,
        accountId: input.accountId ?? p.accountId,
        type: p.type,
        amountMinor: input.amountMinor ?? o.amount.amount,
        occurredAt: createdAt(),
        localDate: input.localDate ?? o.dueDate,
        categoryId: p.categoryId,
        merchant: p.merchant ?? p.name,
        note: p.name,
        isShared: p.isShared,
        source: 'recurring',
        rawInput: null,
        idempotencyKey: `recurring:${o.id}`,
        fxRate: null,
      });
      occurrences[occurrences.indexOf(o)] = {
        ...o,
        status: 'recorded',
        transactionId: tx.id,
        resolvedAt: createdAt(),
      };
      return tx;
    },
    skipRecurringOccurrence(id) {
      const o = occurrences.find((x) => x.id === id);
      if (!o) throw new NotFoundError('Occurrence not found');
      if (o.status === 'skipped') return Promise.resolve();
      if (o.status !== 'pending') throw new ConflictError('Occurrence is already resolved');
      occurrences[occurrences.indexOf(o)] = { ...o, status: 'skipped', resolvedAt: createdAt() };
      return Promise.resolve();
    },
    recurringCommitments(filter) {
      const base = ctx.household(filter.householdId).settings.baseCurrency;
      const active = payments.filter((p) => p.householdId === filter.householdId && p.active);
      const rows: RecurringCommitmentRow[] = [];
      for (const p of active) {
        const row = (dueDate: LocalDate, occurrenceId: string | null, amountMinor: bigint) => ({
          paymentId: p.id,
          occurrenceId,
          dueDate,
          type: p.type,
          categoryId: p.categoryId,
          amountMinor,
          currency: p.amount.currency,
          baseAmountMinor: ctx.toBase(amountMinor, p.amount.currency, base),
        });
        for (const o of occurrences)
          if (
            o.paymentId === p.id &&
            o.status === 'pending' &&
            o.dueDate >= filter.from &&
            o.dueDate < filter.to
          )
            rows.push(row(o.dueDate, o.id, o.amount.amount));
        for (const d of recurringDatesBetween(p, p.nextSeq, filter.from, filter.to))
          if (!occurrences.some((o) => o.paymentId === p.id && o.dueDate === d))
            rows.push(row(d, null, p.amount.amount));
      }
      return Promise.resolve(rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate)));
    },
  };

  function inspectGoal(id: string) {
    const g = findGoal(id);
    return {
      id: g.id,
      name: g.name,
      householdId: g.householdId,
      contributions: contributions.filter((c) => c.goalId === id).length,
    };
  }
  function deleteGoalConfirmed(id: string) {
    const g = findGoal(id);
    goals.splice(goals.indexOf(g), 1);
    for (let i = contributions.length - 1; i >= 0; i -= 1)
      if (contributions[i]?.goalId === id) contributions.splice(i, 1);
    return Promise.resolve();
  }

  return {
    methods,
    goals,
    contributions,
    payments,
    occurrences,
    inspectGoal,
    deleteGoalConfirmed,
    /** Аналог private.schedule_recurring: повертає випадки, про які треба нагадати. */
    scheduleRecurring(): RecurringOccurrence[] {
      const remind: RecurringOccurrence[] = [];
      for (const p of [...payments]) {
        if (!p.active) continue;
        const today = todayOf(p.householdId);
        let seq = p.nextSeq;
        let due = p.nextDue;
        let last: StoredOccurrence | null = null;
        while (due <= today && seq < p.nextSeq + 60) {
          if (!occurrences.some((o) => o.paymentId === p.id && o.dueDate === due)) {
            last = {
              id: ctx.id('occ'),
              householdId: p.householdId,
              paymentId: p.id,
              seq,
              dueDate: due,
              amount: p.amount,
              status: 'pending',
              transactionId: null,
              resolvedAt: null,
            };
            occurrences.push(last);
          }
          seq += 1;
          due = recurringDate(p.anchorDate, p.frequency, p.intervalCount, seq);
        }
        const i = payments.findIndex((x) => x.id === p.id);
        payments[i] = withSchedule({ ...p, nextSeq: seq }, false);
        if (p.remind && last) remind.push(publicOccurrence(last));
      }
      return remind;
    },
    /** Аналог тригера transactions_match_recurring. */
    matchTransaction(t: Transaction) {
      if (t.source === 'recurring' || t.deletedAt !== null || !t.merchant) return;
      const m = t.merchant.trim().toLowerCase();
      const days = (a: LocalDate, b: LocalDate) =>
        Math.abs((Date.parse(a) - Date.parse(b)) / 86_400_000);
      for (const p of payments) {
        if (
          p.householdId !== t.householdId ||
          !p.active ||
          p.type !== t.type ||
          p.merchant?.toLowerCase() !== m
        )
          continue;
        const pending = occurrences
          .filter(
            (o) =>
              o.paymentId === p.id && o.status === 'pending' && days(o.dueDate, t.localDate) <= 7,
          )
          .sort((a, b) => days(a.dueDate, t.localDate) - days(b.dueDate, t.localDate))[0];
        if (pending) {
          occurrences[occurrences.indexOf(pending)] = {
            ...pending,
            status: 'recorded',
            transactionId: t.id,
            resolvedAt: createdAt(),
          };
          return;
        }
        if (days(p.nextDue, t.localDate) <= 7) {
          occurrences.push({
            id: ctx.id('occ'),
            householdId: p.householdId,
            paymentId: p.id,
            seq: p.nextSeq,
            dueDate: p.nextDue,
            amount: p.amount,
            status: 'recorded',
            transactionId: t.id,
            resolvedAt: createdAt(),
          });
          payments[payments.indexOf(p)] = withSchedule({ ...p, nextSeq: p.nextSeq + 1 }, false);
          return;
        }
      }
    },
  };
}
