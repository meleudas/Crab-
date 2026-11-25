import type { CurrencyCode } from '../money/currency.js';
import { type Money, money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import { type LocalDate, localDateOf, parseLocalDate } from '../time/local-date.js';
import { householdMonthOf, previousHouseholdMonth } from '../time/period.js';
import type { DestructiveCredentials } from './destructive.js';
import { NotFoundError, ValidationError } from './errors.js';
import { type GoalForecast, type GoalStatus, forecastGoals, goalOrder } from './goal-forecast.js';
import type { GoalContributionRow, GoalRow, Household } from './model.js';
import type { FinanceRepository, GoalPatchRecord } from './ports.js';
import { cleanText, loadHousehold, parsePositiveAmount } from './shared.js';

/** Ціль у грошах базової валюти. */
export interface Goal {
  readonly id: string;
  readonly householdId: string;
  readonly userId: string;
  readonly name: string;
  readonly target: Money;
  readonly saved: Money;
  readonly deadline: LocalDate | null;
  readonly accountId: string | null;
  readonly priority: number;
  readonly isShared: boolean;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly contributions: number;
  readonly lastContributionOn: LocalDate | null;
}

export interface GoalView {
  readonly goal: Goal;
  /** 0..1 (для смуги прогресу). */
  readonly progress: number;
  readonly remaining: Money;
  readonly requiredMonthly: Money | null;
  readonly monthsLeft: number | null;
  readonly forecastDate: LocalDate | null;
  readonly status: GoalStatus;
}

export interface SavingsMonth {
  readonly key: string;
  readonly net: Money;
  readonly transactions: number;
}

export interface SavingsRate {
  /** Середні заощадження (доходи − витрати) за місяць; null — немає даних. */
  readonly monthly: Money | null;
  /** Останні повні бюджетні місяці (до 3), від найновішого. */
  readonly months: readonly SavingsMonth[];
}

export interface GoalsOverview {
  readonly today: LocalDate;
  readonly savings: SavingsRate;
  readonly goals: readonly GoalView[];
  readonly archived: readonly Goal[];
}

export interface GoalContribution {
  readonly id: string;
  readonly goalId: string;
  readonly userId: string;
  readonly amount: Money;
  readonly localDate: LocalDate;
  readonly note: string | null;
  readonly createdAt: string;
}

export interface GoalInput {
  householdId: string;
  name: string;
  target: Money | string;
  deadline?: LocalDate | string | null;
  accountId?: string | null;
  priority?: number;
  isShared?: boolean;
}

export type GoalUpdate = Partial<Omit<GoalInput, 'householdId'>> & { archived?: boolean };

export const SAVINGS_MONTHS = 3;

export function toGoal(row: GoalRow, base: CurrencyCode): Goal {
  return {
    id: row.id,
    householdId: row.householdId,
    userId: row.userId,
    name: row.name,
    target: money(row.targetMinor, base),
    saved: money(row.savedMinor, base),
    deadline: row.deadline,
    accountId: row.accountId,
    priority: row.priority,
    isShared: row.isShared,
    archived: row.archivedAt !== null,
    createdAt: row.createdAt,
    contributions: row.contributions,
    lastContributionOn: row.lastContributionOn,
  };
}

function toView(row: GoalRow, f: GoalForecast, base: CurrencyCode): GoalView {
  const progress =
    row.savedMinor <= 0n
      ? 0
      : row.savedMinor >= row.targetMinor
        ? 1
        : Number((row.savedMinor * 10_000n) / row.targetMinor) / 10_000;
  return {
    goal: toGoal(row, base),
    progress,
    remaining: money(f.remainingMinor, base),
    requiredMonthly: f.requiredMonthlyMinor === null ? null : money(f.requiredMonthlyMinor, base),
    monthsLeft: f.monthsLeft,
    forecastDate: f.forecastDate,
    status: f.status,
  };
}

function toContribution(r: GoalContributionRow, base: CurrencyCode): GoalContribution {
  return {
    id: r.id,
    goalId: r.goalId,
    userId: r.userId,
    amount: money(r.amountMinor, base),
    localDate: r.localDate,
    note: r.note,
    createdAt: r.createdAt,
  };
}

/**
 * Середні заощадження household за останні повні бюджетні місяці (до 3), що мають операції.
 * Порожні місяці (ще не вели облік) не тягнуть середнє до нуля.
 */
export async function savingsRate(
  repo: FinanceRepository,
  household: Household,
  today: LocalDate,
): Promise<SavingsRate> {
  const startDay = household.settings.monthStartDay;
  const base = household.settings.baseCurrency;
  let month = previousHouseholdMonth(householdMonthOf(today, startDay), startDay);
  const months: SavingsMonth[] = [];
  for (let i = 0; i < SAVINGS_MONTHS; i += 1) {
    const rows = await repo.periodTotals({
      householdId: household.id,
      from: month.start,
      to: month.end,
    });
    const net = rows.reduce(
      (acc, r) => acc + (r.type === 'income' ? r.totalMinor : -r.totalMinor),
      0n,
    );
    const count = rows.reduce((acc, r) => acc + r.count, 0);
    months.push({ key: month.key, net: money(net, base), transactions: count });
    month = previousHouseholdMonth(month, startDay);
  }
  const used = months.filter((m) => m.transactions > 0);
  const monthly =
    used.length === 0
      ? null
      : money(used.reduce((acc, m) => acc + m.net.amount, 0n) / BigInt(used.length), base);
  return { monthly, months };
}

/** Цілі накопичень (SPEC M7): прогрес — явні внески, прогноз — за середніми заощадженнями. */
export function createGoalService(repo: FinanceRepository, clock: () => InstantInput = now) {
  function checkPriority(value: number | undefined): number {
    const v = value ?? 3;
    if (!Number.isInteger(v) || v < 1 || v > 5) throw new ValidationError('priority', 'invalid');
    return v;
  }
  function checkName(value: string): string {
    const v = cleanText(value, 'name', 80);
    if (!v) throw new ValidationError('name', 'required');
    return v;
  }
  function checkDate(value: LocalDate | string | null | undefined, field: string) {
    if (value === undefined || value === null || value === '') return null;
    try {
      return parseLocalDate(value);
    } catch {
      throw new ValidationError(field, 'invalid');
    }
  }
  async function checkAccount(householdId: string, accountId: string | null | undefined) {
    if (!accountId) return null;
    const accounts = await repo.listAccounts(householdId);
    if (!accounts.some((a) => a.id === accountId && !a.archived))
      throw new ValidationError('accountId', 'not_found');
    return accountId;
  }
  async function findGoal(householdId: string, goalId: string): Promise<GoalRow> {
    const g = (await repo.listGoals(householdId)).find((x) => x.id === goalId);
    if (!g) throw new NotFoundError('Goal not found');
    return g;
  }

  return {
    async overview(householdId: string): Promise<GoalsOverview> {
      const household = await loadHousehold(repo, householdId);
      const base = household.settings.baseCurrency;
      const today = localDateOf(clock(), household.settings.timeZone);
      const [rows, savings] = await Promise.all([
        repo.listGoals(householdId),
        savingsRate(repo, household, today),
      ]);
      const forecasts = forecastGoals(rows, savings.monthly?.amount ?? null, today);
      const active = rows.filter((r) => r.archivedAt === null).sort(goalOrder);
      return {
        today,
        savings,
        goals: active.flatMap((r) => {
          const f = forecasts.get(r.id);
          return f ? [toView(r, f, base)] : [];
        }),
        archived: rows.filter((r) => r.archivedAt !== null).map((r) => toGoal(r, base)),
      };
    },

    async create(input: GoalInput): Promise<Goal> {
      const household = await loadHousehold(repo, input.householdId);
      const base = household.settings.baseCurrency;
      const row = await repo.createGoal({
        householdId: household.id,
        name: checkName(input.name),
        targetMinor: parsePositiveAmount(input.target, base, 'target').amount,
        deadline: checkDate(input.deadline, 'deadline'),
        accountId: await checkAccount(household.id, input.accountId),
        priority: checkPriority(input.priority),
        isShared: input.isShared ?? true,
      });
      return toGoal(row, base);
    },

    async update(householdId: string, goalId: string, patch: GoalUpdate): Promise<Goal> {
      const household = await loadHousehold(repo, householdId);
      const base = household.settings.baseCurrency;
      await findGoal(householdId, goalId);
      const rec: GoalPatchRecord = {};
      if (patch.name !== undefined) rec.name = checkName(patch.name);
      if (patch.target !== undefined)
        rec.targetMinor = parsePositiveAmount(patch.target, base, 'target').amount;
      if (patch.deadline !== undefined) rec.deadline = checkDate(patch.deadline, 'deadline');
      if (patch.accountId !== undefined)
        rec.accountId = await checkAccount(householdId, patch.accountId);
      if (patch.priority !== undefined) rec.priority = checkPriority(patch.priority);
      if (patch.isShared !== undefined) rec.isShared = patch.isShared;
      if (patch.archived !== undefined) rec.archived = patch.archived;
      return toGoal(await repo.updateGoal(goalId, rec), base);
    },

    async remove(goalId: string, creds?: DestructiveCredentials): Promise<void> {
      if (creds) {
        await repo.executeDestructive(creds.id, creds);
        return;
      }
      await repo.deleteGoal(goalId);
    },

    /** «Внесок» (або зняття, `withdraw`) — окрема явна дія користувача. */
    async contribute(input: {
      householdId: string;
      goalId: string;
      amount: Money | string;
      withdraw?: boolean;
      localDate?: LocalDate | string;
      note?: string | null;
    }): Promise<{ contribution: GoalContribution; goal: Goal }> {
      const household = await loadHousehold(repo, input.householdId);
      const base = household.settings.baseCurrency;
      const goal = await findGoal(household.id, input.goalId);
      if (goal.archivedAt !== null) throw new ValidationError('goalId', 'archived');
      const amount = parsePositiveAmount(input.amount, base).amount;
      const localDate =
        checkDate(input.localDate, 'localDate') ??
        localDateOf(clock(), household.settings.timeZone);
      const row = await repo.addGoalContribution({
        householdId: household.id,
        goalId: goal.id,
        amountMinor: input.withdraw ? -amount : amount,
        localDate,
        note: cleanText(input.note, 'note', 200),
      });
      const updated = await findGoal(household.id, goal.id);
      return { contribution: toContribution(row, base), goal: toGoal(updated, base) };
    },

    async removeContribution(id: string): Promise<void> {
      await repo.deleteGoalContribution(id);
    },

    async contributions(householdId: string, goalId: string): Promise<GoalContribution[]> {
      const household = await loadHousehold(repo, householdId);
      const rows = await repo.listGoalContributions(goalId);
      return rows.map((r) => toContribution(r, household.settings.baseCurrency));
    },
  };
}

export type GoalService = ReturnType<typeof createGoalService>;
