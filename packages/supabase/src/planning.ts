import {
  type CurrencyCode,
  type FinanceRepository,
  type GoalContributionRow,
  type GoalRow,
  type LocalDate,
  NotFoundError,
  type OccurrenceStatus,
  type RecurringFrequency,
  type RecurringOccurrence,
  type RecurringPayment,
  type Tables,
  type Transaction,
  assertCurrencyCode,
  money,
} from '@crab/core';
import type { PostgrestError } from '@supabase/supabase-js';
import type { CrabSupabaseClient } from './repository.js';

type PlanningMethods = Pick<
  FinanceRepository,
  | 'setNotificationPrefs'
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

export interface PlanningHelpers {
  unwrap: <T>(result: { data: T; error: PostgrestError | null }) => NonNullable<T>;
  check: (result: { error: PostgrestError | null }) => void;
  toDbMinor: (value: bigint) => number;
  tx: (row: Tables<'transactions'>) => Promise<Transaction>;
}

const GOAL_COLUMNS =
  'id, household_id, user_id, name, target_minor, deadline, account_id, priority, is_shared, archived_at, created_at';
const CONTRIBUTION_COLUMNS =
  'id, household_id, goal_id, user_id, amount_minor, local_date, note, created_at';
const PAYMENT_COLUMNS =
  'id, household_id, user_id, name, type, amount_minor, currency, account_id, category_id, merchant, frequency, interval_count, anchor_date, next_due, remind, is_shared, active, created_at';
const OCCURRENCE_COLUMNS =
  'id, household_id, payment_id, due_date, amount_minor, currency, status, transaction_id, resolved_at';

type GoalTableRow = Pick<
  Tables<'goals'>,
  | 'id'
  | 'household_id'
  | 'user_id'
  | 'name'
  | 'target_minor'
  | 'deadline'
  | 'account_id'
  | 'priority'
  | 'is_shared'
  | 'archived_at'
  | 'created_at'
>;

function toFrequency(value: string): RecurringFrequency {
  return value === 'weekly' || value === 'yearly' ? value : 'monthly';
}

function toStatus(value: string): OccurrenceStatus {
  return value === 'recorded' || value === 'skipped' ? value : 'pending';
}

function goalFromTable(r: GoalTableRow): GoalRow {
  return {
    id: r.id,
    householdId: r.household_id,
    userId: r.user_id,
    name: r.name,
    targetMinor: BigInt(r.target_minor),
    deadline: r.deadline as LocalDate | null,
    accountId: r.account_id,
    priority: r.priority,
    isShared: r.is_shared,
    archivedAt: r.archived_at,
    createdAt: r.created_at,
    savedMinor: 0n,
    contributions: 0,
    lastContributionOn: null,
  };
}

function toContribution(r: Tables<'goal_contributions'>): GoalContributionRow {
  return {
    id: r.id,
    householdId: r.household_id,
    goalId: r.goal_id,
    userId: r.user_id,
    amountMinor: BigInt(r.amount_minor),
    localDate: r.local_date as LocalDate,
    note: r.note,
    createdAt: r.created_at,
  };
}

function toPayment(
  r: Omit<Tables<'recurring_payments'>, 'next_seq' | 'updated_at'>,
): RecurringPayment {
  const currency = assertCurrencyCode(r.currency);
  return {
    id: r.id,
    householdId: r.household_id,
    userId: r.user_id,
    name: r.name,
    type: r.type,
    amount: money(BigInt(r.amount_minor), currency),
    accountId: r.account_id,
    categoryId: r.category_id,
    merchant: r.merchant,
    frequency: toFrequency(r.frequency),
    intervalCount: r.interval_count,
    anchorDate: r.anchor_date as LocalDate,
    nextDue: r.next_due as LocalDate,
    remind: r.remind,
    isShared: r.is_shared,
    active: r.active,
    createdAt: r.created_at,
  };
}

function toOccurrence(
  r: Pick<
    Tables<'recurring_occurrences'>,
    | 'id'
    | 'household_id'
    | 'payment_id'
    | 'due_date'
    | 'amount_minor'
    | 'currency'
    | 'status'
    | 'transaction_id'
    | 'resolved_at'
  >,
): RecurringOccurrence {
  return {
    id: r.id,
    householdId: r.household_id,
    paymentId: r.payment_id,
    dueDate: r.due_date as LocalDate,
    amount: money(BigInt(r.amount_minor), assertCurrencyCode(r.currency)),
    status: toStatus(r.status),
    transactionId: r.transaction_id,
    resolvedAt: r.resolved_at,
  };
}

/** Фаза 7 поверх Supabase: цілі, регулярні платежі, резерв бюджету (RLS користувача). */
export function createSupabasePlanning(
  client: CrabSupabaseClient,
  h: PlanningHelpers,
): PlanningMethods {
  const { unwrap, check, toDbMinor } = h;

  async function listGoalRows(householdId: string): Promise<GoalRow[]> {
    const rows = unwrap(await client.rpc('list_goals', { p_household_id: householdId }));
    return rows.map((g) => ({
      id: g.id,
      householdId,
      userId: g.user_id,
      name: g.name,
      targetMinor: BigInt(g.target_minor),
      // генератор типів вважає колонки RETURNS TABLE не-null; насправді можуть бути null
      deadline: (g.deadline as LocalDate | null) ?? null,
      accountId: (g.account_id as string | null) ?? null,
      priority: g.priority,
      isShared: g.is_shared,
      archivedAt: (g.archived_at as string | null) ?? null,
      createdAt: g.created_at,
      savedMinor: BigInt(g.saved_minor),
      contributions: g.contributions,
      lastContributionOn: (g.last_contribution_on as LocalDate | null) ?? null,
    }));
  }

  async function goalById(id: string): Promise<GoalRow> {
    const row = unwrap(
      await client.from('goals').select('household_id').eq('id', id).maybeSingle(),
    );
    const g = (await listGoalRows(row.household_id)).find((x) => x.id === id);
    if (!g) throw new NotFoundError('Goal not found');
    return g;
  }

  return {
    async setNotificationPrefs(householdId, prefs) {
      check(
        await client.rpc('set_notification_prefs', {
          p_household_id: householdId,
          ...(prefs.budget !== undefined ? { p_budget: prefs.budget } : {}),
          ...(prefs.recurring !== undefined ? { p_recurring: prefs.recurring } : {}),
          ...(prefs.digest !== undefined ? { p_digest: prefs.digest } : {}),
        }),
      );
    },

    listGoals: listGoalRows,
    async createGoal(input) {
      const row = unwrap(
        await client
          .from('goals')
          .insert({
            household_id: input.householdId,
            name: input.name,
            target_minor: toDbMinor(input.targetMinor),
            deadline: input.deadline,
            account_id: input.accountId,
            priority: input.priority,
            is_shared: input.isShared,
          })
          .select(GOAL_COLUMNS)
          .single(),
      );
      return goalFromTable(row);
    },
    async updateGoal(id, patch) {
      unwrap(
        await client
          .from('goals')
          .update({
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.targetMinor !== undefined
              ? { target_minor: toDbMinor(patch.targetMinor) }
              : {}),
            ...(patch.deadline !== undefined ? { deadline: patch.deadline } : {}),
            ...(patch.accountId !== undefined ? { account_id: patch.accountId } : {}),
            ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
            ...(patch.isShared !== undefined ? { is_shared: patch.isShared } : {}),
            ...(patch.archived !== undefined
              ? { archived_at: patch.archived ? new Date().toISOString() : null }
              : {}),
          })
          .eq('id', id)
          .select('id')
          .single(),
      );
      return goalById(id);
    },
    async deleteGoal(id) {
      unwrap(await client.from('goals').delete().eq('id', id).select('id').single());
    },
    async listGoalContributions(goalId) {
      const rows = unwrap(
        await client
          .from('goal_contributions')
          .select(CONTRIBUTION_COLUMNS)
          .eq('goal_id', goalId)
          .order('local_date', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(200),
      );
      return rows.map(toContribution);
    },
    async addGoalContribution(input) {
      const row = unwrap(
        await client
          .from('goal_contributions')
          .insert({
            household_id: input.householdId,
            goal_id: input.goalId,
            amount_minor: toDbMinor(input.amountMinor),
            local_date: input.localDate,
            note: input.note,
          })
          .select(CONTRIBUTION_COLUMNS)
          .single(),
      );
      return toContribution(row);
    },
    async deleteGoalContribution(id) {
      unwrap(await client.from('goal_contributions').delete().eq('id', id).select('id').single());
    },

    async listRecurringPayments(householdId) {
      const rows = unwrap(
        await client
          .from('recurring_payments')
          .select(PAYMENT_COLUMNS)
          .eq('household_id', householdId)
          .order('next_due'),
      );
      return rows.map(toPayment);
    },
    async createRecurringPayment(input) {
      const row = unwrap(
        await client
          .from('recurring_payments')
          .insert({
            household_id: input.householdId,
            name: input.name,
            type: input.type,
            amount_minor: toDbMinor(input.amountMinor),
            account_id: input.accountId,
            category_id: input.categoryId,
            merchant: input.merchant,
            frequency: input.frequency,
            interval_count: input.intervalCount,
            anchor_date: input.anchorDate,
            remind: input.remind,
            is_shared: input.isShared,
          })
          .select(PAYMENT_COLUMNS)
          .single(),
      );
      return toPayment(row);
    },
    async updateRecurringPayment(id, patch) {
      const row = unwrap(
        await client
          .from('recurring_payments')
          .update({
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.type !== undefined ? { type: patch.type } : {}),
            ...(patch.amountMinor !== undefined
              ? { amount_minor: toDbMinor(patch.amountMinor) }
              : {}),
            ...(patch.accountId !== undefined ? { account_id: patch.accountId } : {}),
            ...(patch.categoryId !== undefined ? { category_id: patch.categoryId } : {}),
            ...(patch.merchant !== undefined ? { merchant: patch.merchant } : {}),
            ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
            ...(patch.intervalCount !== undefined ? { interval_count: patch.intervalCount } : {}),
            ...(patch.anchorDate !== undefined ? { anchor_date: patch.anchorDate } : {}),
            ...(patch.remind !== undefined ? { remind: patch.remind } : {}),
            ...(patch.isShared !== undefined ? { is_shared: patch.isShared } : {}),
            ...(patch.active !== undefined ? { active: patch.active } : {}),
          })
          .eq('id', id)
          .select(PAYMENT_COLUMNS)
          .single(),
      );
      return toPayment(row);
    },
    async deleteRecurringPayment(id) {
      unwrap(await client.from('recurring_payments').delete().eq('id', id).select('id').single());
    },
    async listRecurringOccurrences(filter) {
      let q = client
        .from('recurring_occurrences')
        .select(OCCURRENCE_COLUMNS)
        .eq('household_id', filter.householdId);
      if (filter.status) q = q.eq('status', filter.status);
      if (filter.paymentId) q = q.eq('payment_id', filter.paymentId);
      const rows = unwrap(
        await q.order('due_date', { ascending: false }).limit(filter.limit ?? 200),
      );
      return rows.map(toOccurrence);
    },
    async recordRecurringOccurrence(input) {
      const row = unwrap(
        await client
          .rpc('record_recurring_occurrence', {
            p_occurrence_id: input.occurrenceId,
            ...(input.amountMinor !== undefined
              ? { p_amount_minor: toDbMinor(input.amountMinor) }
              : {}),
            ...(input.localDate !== undefined ? { p_local_date: input.localDate } : {}),
            ...(input.accountId !== undefined ? { p_account_id: input.accountId } : {}),
          })
          .single(),
      );
      return h.tx(row);
    },
    async skipRecurringOccurrence(id) {
      check(await client.rpc('skip_recurring_occurrence', { p_occurrence_id: id }));
    },
    async recurringCommitments(filter) {
      const rows = unwrap(
        await client.rpc('recurring_commitments', {
          p_household_id: filter.householdId,
          p_from: filter.from,
          p_to: filter.to,
        }),
      );
      return rows.map((r) => ({
        paymentId: r.payment_id,
        occurrenceId: (r.occurrence_id as string | null) ?? null,
        dueDate: r.due_date as LocalDate,
        type: r.type,
        categoryId: (r.category_id as string | null) ?? null,
        amountMinor: BigInt(r.amount_minor),
        currency: assertCurrencyCode(r.currency) satisfies CurrencyCode,
        baseAmountMinor:
          (r.base_amount_minor as number | null) === null ? null : BigInt(r.base_amount_minor),
      }));
    },
  };
}
