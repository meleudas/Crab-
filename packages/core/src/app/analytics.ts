import { CURRENCIES, type CurrencyCode } from '../money/currency.js';
import { type Money, money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import { type LocalDate, addDays, localDateOf, toPlainDate } from '../time/local-date.js';
import {
  type HouseholdMonth,
  householdMonthByKey,
  householdMonthOf,
  previousHouseholdMonth,
} from '../time/period.js';
import { categoryWithDescendants } from './categories.js';
import { NotFoundError, ValidationError } from './errors.js';
import type { Category, Household, Member, PeriodTotalRow } from './model.js';
import type { AnalyticsFilter, AnalyticsTotalRow, FinanceRepository } from './ports.js';
import {
  type PeriodComparison,
  type PeriodSummary,
  comparePeriods,
  summarizePeriod,
} from './summary.js';

/** Фільтри дашборда (SPEC M9): місяць, валюта показу, рахунок, категорія, учасник, видимість. */
export interface AnalyticsQuery {
  householdId: string;
  /** Бюджетний місяць `YYYY-MM`; за замовчуванням поточний. */
  monthKey?: string;
  currency?: CurrencyCode;
  accountId?: string;
  /** Категорія разом із підкатегоріями. */
  categoryId?: string;
  userId?: string;
  isShared?: boolean;
}

export interface CashflowPoint {
  readonly monthKey: string;
  readonly income: Money;
  readonly expense: Money;
  readonly net: Money;
}

export interface DailyPoint {
  /** День періоду, з 1. */
  readonly day: number;
  readonly date: LocalDate;
  readonly expense: Money;
  /** Накопичені витрати місяця; null — день ще не настав. */
  readonly cumulative: Money | null;
  /** Накопичені витрати попереднього місяця на той самий день періоду; null — такого дня не було. */
  readonly previousCumulative: Money | null;
}

export interface NetWorthPoint {
  readonly monthKey: string;
  readonly date: LocalDate;
  readonly total: Money;
  readonly accounts: readonly { accountId: string; name: string; value: Money | null }[];
  /** Рахунків без курсу до валюти показу (у total не входять). */
  readonly missing: number;
}

export interface MerchantTotal {
  readonly merchant: string;
  readonly total: Money;
  readonly count: number;
}

export interface Dashboard {
  readonly currency: CurrencyCode;
  readonly baseCurrency: CurrencyCode;
  readonly today: LocalDate;
  readonly month: HouseholdMonth;
  readonly previousMonth: HouseholdMonth;
  readonly yearAgoMonth: HouseholdMonth;
  readonly summary: PeriodSummary;
  /** Місяць до місяця. */
  readonly vsPrevious: PeriodComparison;
  /** Рік до року (той самий бюджетний місяць торік). */
  readonly vsYearAgo: PeriodComparison;
  /** Cashflow за 12 бюджетних місяців, що закінчуються обраним. */
  readonly cashflow: readonly CashflowPoint[];
  readonly daily: readonly DailyPoint[];
  readonly merchants: readonly MerchantTotal[];
  readonly netWorth: readonly NetWorthPoint[];
  /** Транзакцій без курсу до валюти показу (не враховані в графіках). */
  readonly missingRates: number;
  readonly currencies: readonly CurrencyCode[];
}

const CASHFLOW_MONTHS = 12;

/** Порядок перемикача: базова валюта першою, далі — як у довіднику (UAH, USD, EUR, PLN). */
function orderCurrencies(list: readonly CurrencyCode[], base: CurrencyCode): CurrencyCode[] {
  const order = Object.keys(CURRENCIES);
  const rank = (c: CurrencyCode) => (c === base ? -1 : order.indexOf(c));
  return [...new Set(list)].sort((a, b) => rank(a) - rank(b));
}

function monthsBack(month: HouseholdMonth, n: number, startDay: number): HouseholdMonth {
  let m = month;
  for (let i = 0; i < n; i++) m = previousHouseholdMonth(m, startDay);
  return m;
}

function bucketOf(month: HouseholdMonth): LocalDate {
  return `${month.key}-01` as LocalDate;
}

/** Аналітика (SPEC M9, фаза 8): усі суми рахує БД (`analytics_totals` …), тут лише складання. */
export function createAnalyticsService(repo: FinanceRepository, clock: () => InstantInput = now) {
  async function context(householdId: string): Promise<{
    household: Household;
    categories: Category[];
  }> {
    const [households, categories] = await Promise.all([
      repo.listHouseholds(),
      repo.listCategories(householdId),
    ]);
    const household = households.find((h) => h.id === householdId && h.deletedAt === null);
    if (!household) throw new NotFoundError('Household not found');
    return { household, categories };
  }

  function resolveMonth(household: Household, monthKey: string | undefined): HouseholdMonth {
    const startDay = household.settings.monthStartDay;
    try {
      return monthKey
        ? householdMonthByKey(monthKey, startDay)
        : householdMonthOf(localDateOf(clock(), household.settings.timeZone), startDay);
    } catch {
      throw new ValidationError('monthKey', 'invalid');
    }
  }

  function filterOf(
    query: AnalyticsQuery,
    categories: readonly Category[],
    from: LocalDate,
    to: LocalDate,
  ): AnalyticsFilter {
    return {
      householdId: query.householdId,
      from,
      to,
      ...(query.currency ? { currency: query.currency } : {}),
      ...(query.accountId ? { accountId: query.accountId } : {}),
      ...(query.categoryId
        ? { categoryIds: categoryWithDescendants(categories, query.categoryId) }
        : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.isShared !== undefined ? { isShared: query.isShared } : {}),
    };
  }

  function toPeriodRows(rows: readonly AnalyticsTotalRow[], bucket: LocalDate): PeriodTotalRow[] {
    return rows
      .filter((r) => r.bucket === bucket)
      .map((r) => ({
        type: r.type,
        categoryId: r.categoryId,
        totalMinor: r.totalMinor,
        count: r.count,
      }));
  }

  return {
    /** Валюти для перемикача: базова, валюти рахунків і ті, що мають свіжий курс НБУ. */
    async currencies(householdId: string): Promise<CurrencyCode[]> {
      const { household } = await context(householdId);
      return orderCurrencies(
        await repo.analyticsCurrencies(householdId),
        household.settings.baseCurrency,
      );
    },

    async dashboard(query: AnalyticsQuery): Promise<Dashboard> {
      const { household, categories } = await context(query.householdId);
      const base = household.settings.baseCurrency;
      const currency = query.currency ?? base;
      const startDay = household.settings.monthStartDay;
      const today = localDateOf(clock(), household.settings.timeZone);
      const month = resolveMonth(household, query.monthKey);
      const previousMonth = previousHouseholdMonth(month, startDay);
      const yearAgoMonth = monthsBack(month, 12, startDay);
      const q = { ...query, currency };

      const [monthly, daily, merchants, currencies, accounts] = await Promise.all([
        repo.analyticsTotals({
          ...filterOf(q, categories, yearAgoMonth.start, month.end),
          bucket: 'month',
        }),
        repo.analyticsTotals({
          ...filterOf(q, categories, previousMonth.start, month.end),
          bucket: 'day',
        }),
        repo.analyticsMerchants({ ...filterOf(q, categories, month.start, month.end), limit: 10 }),
        repo.analyticsCurrencies(household.id),
        repo.listAccounts(household.id),
      ]);

      const summaryOf = (m: HouseholdMonth) =>
        summarizePeriod(toPeriodRows(monthly, bucketOf(m)), categories, currency);
      const summary = summaryOf(month);
      const previous = summaryOf(previousMonth);
      const yearAgo = summaryOf(yearAgoMonth);

      const cashflow: CashflowPoint[] = [];
      for (let i = CASHFLOW_MONTHS - 1; i >= 0; i--) {
        const m = monthsBack(month, i, startDay);
        const s = i === 0 ? summary : i === 1 ? previous : summaryOf(m);
        cashflow.push({ monthKey: m.key, income: s.income, expense: s.expense, net: s.net });
      }

      const expenseByDay = new Map<string, bigint>();
      for (const r of daily)
        if (r.type === 'expense')
          expenseByDay.set(r.bucket, (expenseByDay.get(r.bucket) ?? 0n) + r.totalMinor);
      const days = (m: HouseholdMonth) =>
        toPlainDate(m.start).until(toPlainDate(m.end), { largestUnit: 'days' }).days;
      const prevCumulative: bigint[] = [];
      let acc = 0n;
      for (let i = 0; i < days(previousMonth); i++) {
        acc += expenseByDay.get(addDays(previousMonth.start, i)) ?? 0n;
        prevCumulative.push(acc);
      }
      const dailyPoints: DailyPoint[] = [];
      acc = 0n;
      for (let i = 0; i < days(month); i++) {
        const date = addDays(month.start, i);
        const amount = expenseByDay.get(date) ?? 0n;
        acc += amount;
        const prev = prevCumulative[i];
        dailyPoints.push({
          day: i + 1,
          date,
          expense: money(amount, currency),
          cumulative: date <= today ? money(acc, currency) : null,
          previousCumulative: prev === undefined ? null : money(prev, currency),
        });
      }

      // net worth: кінець кожного з 12 місяців (для поточного — сьогодні), без майбутніх
      const points: { monthKey: string; date: LocalDate }[] = [];
      for (let i = CASHFLOW_MONTHS - 1; i >= 0; i--) {
        const m = monthsBack(month, i, startDay);
        if (m.start > today) continue;
        const last = addDays(m.end, -1);
        points.push({ monthKey: m.key, date: last < today ? last : today });
      }
      const series = await repo.netWorthSeries({
        householdId: household.id,
        dates: points.map((p) => p.date),
        currency,
      });
      const names = new Map(accounts.map((a) => [a.id, a.name]));
      const netWorth: NetWorthPoint[] = points.map((p) => {
        const rows = series.filter((r) => r.onDate === p.date);
        return {
          monthKey: p.monthKey,
          date: p.date,
          total: money(
            rows.reduce((s, r) => s + (r.valueMinor ?? 0n), 0n),
            currency,
          ),
          missing: rows.filter((r) => r.valueMinor === null).length,
          accounts: rows.map((r) => ({
            accountId: r.accountId,
            name: names.get(r.accountId) ?? '',
            value: r.valueMinor === null ? null : money(r.valueMinor, currency),
          })),
        };
      });

      return {
        currency,
        baseCurrency: base,
        today,
        month,
        previousMonth,
        yearAgoMonth,
        summary,
        vsPrevious: comparePeriods(summary, previous),
        vsYearAgo: comparePeriods(summary, yearAgo),
        cashflow,
        daily: dailyPoints,
        merchants: merchants.map((m) => ({
          merchant: m.merchant,
          total: money(m.totalMinor, currency),
          count: m.count,
        })),
        netWorth,
        missingRates: monthly.reduce((s, r) => s + r.missing, 0),
        currencies: orderCurrencies([...currencies, currency], base),
      };
    },
  };
}

export type AnalyticsService = ReturnType<typeof createAnalyticsService>;

/** Ім'я автора для таблиць/експорту. */
export function memberName(members: readonly Member[], userId: string): string {
  return members.find((m) => m.userId === userId)?.displayName ?? '—';
}
