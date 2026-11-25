import { type Money, money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import { type LocalDate, addDays, localDateOf, toPlainDate } from '../time/local-date.js';
import { type HouseholdMonth, householdMonthOf, previousHouseholdMonth } from '../time/period.js';
import { type MerchantTotal, createAnalyticsService } from './analytics.js';
import type { BudgetLine } from './budgets.js';
import { createBudgetService } from './budgets.js';
import { type GoalView, createGoalService } from './goals.js';
import type { Household } from './model.js';
import type { FinanceRepository } from './ports.js';
import type { PriceChange } from './price-changes.js';
import { type UpcomingPayment, createRecurringService } from './recurring.js';
import { loadHousehold } from './shared.js';
import { type CategoryTotal, type PeriodComparison, summarizePeriod } from './summary.js';

/** «Інсайт» дайджесту — лише цифри (рішення фази 7, п. 5): без AI і без порад. */
export interface DigestInsight {
  readonly kind: 'category_up' | 'category_down';
  readonly categoryId: string | null;
  readonly name: string | null;
  readonly icon: string | null;
  readonly current: Money;
  readonly previous: Money;
  /** Зміна у % до попереднього тижня (ціле); null — минулого тижня 0. */
  readonly pct: number | null;
}

export interface WeeklyDigest {
  readonly household: Household;
  /** Понеділок тижня (включно). */
  readonly from: LocalDate;
  /** Наступний понеділок (не включно). */
  readonly to: LocalDate;
  readonly expense: Money;
  readonly income: Money;
  readonly previousExpense: Money;
  /** Зміна витрат до попереднього тижня, %; null — минулого тижня витрат не було. */
  readonly expenseChangePct: number | null;
  readonly topCategories: readonly CategoryTotal[];
  /** Бюджети поточного бюджетного місяця (з «заплановано»). */
  readonly budgets: readonly BudgetLine[];
  /** Регулярні платежі на наступні 7 днів. */
  readonly upcoming: readonly UpcomingPayment[];
  readonly goals: readonly GoalView[];
  /** Зміни цін підписок цього тижня. */
  readonly priceChanges: readonly PriceChange[];
  readonly insight: DigestInsight | null;
}

/** Місячний підсумок (фаза 9, п. 5): щойно завершений бюджетний місяць — цифри з БД. */
export interface MonthlyDigest {
  readonly household: Household;
  readonly month: HouseholdMonth;
  readonly income: Money;
  readonly expense: Money;
  readonly net: Money;
  /** До попереднього місяця і до того самого місяця торік. */
  readonly vsPrevious: PeriodComparison;
  readonly vsYearAgo: PeriodComparison;
  readonly topCategories: readonly CategoryTotal[];
  readonly merchants: readonly MerchantTotal[];
  /** Бюджети завершеного місяця (фактичні витрати). */
  readonly budgets: readonly BudgetLine[];
  readonly goals: readonly GoalView[];
  readonly netWorth: Money | null;
}

/** Понеділок тижня дати. */
export function weekStartOf(date: LocalDate): LocalDate {
  return addDays(date, 1 - toPlainDate(date).dayOfWeek);
}

function pctChange(current: bigint, previous: bigint): number | null {
  if (previous === 0n) return null;
  return Math.round(Number(((current - previous) * 1000n) / previous) / 10);
}

/** Найбільша зміна категорії витрат (≥ 10% і ≥ 1% від витрат тижня), спершу зростання. */
export function digestInsight(
  current: readonly CategoryTotal[],
  previous: readonly CategoryTotal[],
  weekExpense: bigint,
): DigestInsight | null {
  const prevById = new Map(previous.map((c) => [c.categoryId, c]));
  const ids = new Set([...current.map((c) => c.categoryId), ...prevById.keys()]);
  const curById = new Map(current.map((c) => [c.categoryId, c]));
  let best: DigestInsight | null = null;
  let bestDelta = 0n;
  for (const id of ids) {
    const cur = curById.get(id);
    const prev = prevById.get(id);
    const curMinor = cur?.total.amount ?? 0n;
    const prevMinor = prev?.total.amount ?? 0n;
    const delta = curMinor - prevMinor;
    const absDelta = delta < 0n ? -delta : delta;
    if (absDelta === 0n || absDelta * 100n < weekExpense) continue;
    const pct = pctChange(curMinor, prevMinor);
    if (pct !== null && Math.abs(pct) < 10) continue;
    // зростання важливіше за спад: спад обираємо, лише якщо зростань немає
    const better =
      best === null ||
      (delta > 0n && best.kind === 'category_down') ||
      (delta > 0n === (best.kind === 'category_up') && absDelta > bestDelta);
    if (!better) continue;
    const ref = cur ?? prev;
    const currency = (cur ?? prev)?.total.currency;
    if (!ref || !currency) continue;
    best = {
      kind: delta > 0n ? 'category_up' : 'category_down',
      categoryId: id,
      name: ref.name,
      icon: ref.icon,
      current: money(curMinor, currency),
      previous: money(prevMinor, currency),
      pct,
    };
    bestDelta = absDelta;
  }
  return best;
}

/** Дайджести: щотижневий (неділя ввечері) і місячний підсумок (фаза 9). Лише цифри з БД. */
export function createDigestService(repo: FinanceRepository, clock: () => InstantInput = now) {
  const budgets = createBudgetService(repo, clock);
  const goals = createGoalService(repo, clock);
  const recurring = createRecurringService(repo, clock);

  const analytics = createAnalyticsService(repo, clock);

  return {
    /** Підсумок бюджетного місяця `monthKey` (за замовчуванням — попереднього, щойно завершеного). */
    async monthly(query: { householdId: string; monthKey?: string }): Promise<MonthlyDigest> {
      const household = await loadHousehold(repo, query.householdId);
      const startDay = household.settings.monthStartDay;
      const today = localDateOf(clock(), household.settings.timeZone);
      const monthKey =
        query.monthKey ?? previousHouseholdMonth(householdMonthOf(today, startDay), startDay).key;
      const [d, overview, goalsOverview] = await Promise.all([
        analytics.dashboard({ householdId: household.id, monthKey }),
        budgets.overview({ householdId: household.id, monthKey }),
        goals.overview(household.id),
      ]);
      return {
        household,
        month: d.month,
        income: d.summary.income,
        expense: d.summary.expense,
        net: d.summary.net,
        vsPrevious: d.vsPrevious,
        vsYearAgo: d.vsYearAgo,
        topCategories: d.summary.expenseByCategory.slice(0, 3),
        merchants: d.merchants.slice(0, 3),
        budgets: [...(overview.total ? [overview.total] : []), ...overview.categories],
        goals: goalsOverview.goals,
        netWorth: d.netWorth.at(-1)?.total ?? null,
      };
    },

    async weekly(query: { householdId: string; weekStart?: LocalDate }): Promise<WeeklyDigest> {
      const household = await loadHousehold(repo, query.householdId);
      const base = household.settings.baseCurrency;
      const today = localDateOf(clock(), household.settings.timeZone);
      const from = query.weekStart ?? weekStartOf(today);
      const to = addDays(from, 7);
      const prevFrom = addDays(from, -7);
      const categories = await repo.listCategories(household.id);
      const [cur, prev, overview, upcoming, goalsOverview, priceChanges] = await Promise.all([
        repo.periodTotals({ householdId: household.id, from, to }),
        repo.periodTotals({ householdId: household.id, from: prevFrom, to: from }),
        budgets.overview({
          householdId: household.id,
          monthKey: householdMonthOf(addDays(to, -1), household.settings.monthStartDay).key,
        }),
        recurring.upcoming({ householdId: household.id, from: to, days: 7 }),
        goals.overview(household.id),
        recurring.priceChanges({ householdId: household.id, since: from }),
      ]);
      const week = summarizePeriod(cur, categories, base);
      const before = summarizePeriod(prev, categories, base);
      return {
        household,
        from,
        to,
        expense: week.expense,
        income: week.income,
        previousExpense: before.expense,
        expenseChangePct: pctChange(week.expense.amount, before.expense.amount),
        topCategories: week.expenseByCategory.slice(0, 3),
        budgets: [...(overview.total ? [overview.total] : []), ...overview.categories],
        upcoming: upcoming.filter((u) => u.payment.type === 'expense'),
        goals: goalsOverview.goals,
        priceChanges: priceChanges.filter((c) => c.changedOn < to),
        insight: digestInsight(
          week.expenseByCategory,
          before.expenseByCategory,
          week.expense.amount,
        ),
      };
    },
  };
}

export type DigestService = ReturnType<typeof createDigestService>;
