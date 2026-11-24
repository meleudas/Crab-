import { type CurrencyCode, CURRENCIES, isCurrencyCode } from '../money/currency.js';
import { convert, createFxRateSnapshot } from '../money/fx.js';
import { money } from '../money/money.js';
import type { LocalDate } from '../time/local-date.js';
import { householdMonthOf } from '../time/period.js';
import type { Account, Household, Transaction, Transfer } from './model.js';
import type {
  AnalyticsFilter,
  AnalyticsTotalRow,
  FinanceRepository,
  MerchantTotalRow,
  NetWorthPointRow,
} from './ports.js';

/** In-memory відповідник SQL-агрегатів фази 8 (для тестів ядра і web). */
export function createMemoryAnalytics(deps: {
  household: (hid: string) => Household;
  accounts: readonly Account[];
  transactions: readonly Transaction[];
  transfers: readonly Transfer[];
  fxRates: Readonly<Record<string, string>> | undefined;
}): Pick<
  FinanceRepository,
  'analyticsTotals' | 'analyticsMerchants' | 'netWorthSeries' | 'analyticsCurrencies'
> {
  /** Сума з `from` у `to` за курсом сіду ('USD/UAH' або обернений); null — курсу немає. */
  function convertMinor(amount: bigint, from: CurrencyCode, to: CurrencyCode): bigint | null {
    if (from === to) return amount;
    const direct = deps.fxRates?.[`${from}/${to}`];
    const inverse = deps.fxRates?.[`${to}/${from}`];
    const snap = direct
      ? createFxRateSnapshot({ base: from, quote: to, rate: direct, asOf: 'memory' })
      : inverse
        ? createFxRateSnapshot({ base: to, quote: from, rate: inverse, asOf: 'memory' })
        : null;
    return snap ? convert(money(amount, from), snap).amount : null;
  }

  function rows(filter: AnalyticsFilter) {
    const base = deps.household(filter.householdId).settings.baseCurrency;
    const target = filter.currency ?? base;
    return deps.transactions
      .filter(
        (t) =>
          t.householdId === filter.householdId &&
          t.deletedAt === null &&
          t.localDate >= filter.from &&
          t.localDate < filter.to &&
          (filter.accountId === undefined || t.accountId === filter.accountId) &&
          (filter.categoryIds === undefined ||
            (t.categoryId !== null && filter.categoryIds.includes(t.categoryId))) &&
          (filter.userId === undefined || t.userId === filter.userId) &&
          (filter.isShared === undefined || t.isShared === filter.isShared),
      )
      .map((t) => ({ t, amount: convertMinor(t.baseAmount.amount, base, target) }));
  }

  return {
    analyticsTotals(filter) {
      const startDay = deps.household(filter.householdId).settings.monthStartDay;
      const groups = new Map<string, AnalyticsTotalRow>();
      for (const { t, amount } of rows(filter)) {
        const bucket =
          filter.bucket === 'day'
            ? t.localDate
            : filter.bucket === 'month'
              ? (`${householdMonthOf(t.localDate, startDay).key}-01` as LocalDate)
              : filter.from;
        const key = `${bucket}|${t.type}|${t.categoryId ?? ''}`;
        const g = groups.get(key) ?? {
          bucket,
          type: t.type,
          categoryId: t.categoryId,
          totalMinor: 0n,
          count: 0,
          missing: 0,
        };
        groups.set(
          key,
          amount === null
            ? { ...g, missing: g.missing + 1 }
            : { ...g, totalMinor: g.totalMinor + amount, count: g.count + 1 },
        );
      }
      return Promise.resolve([...groups.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)));
    },

    analyticsMerchants(filter) {
      const groups = new Map<string, MerchantTotalRow & { last: LocalDate }>();
      for (const { t, amount } of rows(filter)) {
        const name = t.merchant?.trim();
        if (t.type !== 'expense' || !name) continue;
        const key = name.toLowerCase();
        const g = groups.get(key) ?? {
          merchant: name,
          totalMinor: 0n,
          count: 0,
          missing: 0,
          last: t.localDate,
        };
        const latest = t.localDate >= g.last;
        groups.set(key, {
          merchant: latest ? name : g.merchant,
          last: latest ? t.localDate : g.last,
          totalMinor: g.totalMinor + (amount ?? 0n),
          count: g.count + (amount === null ? 0 : 1),
          missing: g.missing + (amount === null ? 1 : 0),
        });
      }
      return Promise.resolve(
        [...groups.values()]
          .sort((a, b) =>
            a.totalMinor === b.totalMinor
              ? b.count - a.count
              : a.totalMinor > b.totalMinor
                ? -1
                : 1,
          )
          .slice(0, filter.limit ?? 10)
          .map(({ merchant, totalMinor, count, missing }) => ({
            merchant,
            totalMinor,
            count,
            missing,
          })),
      );
    },

    netWorthSeries(query) {
      const target = query.currency ?? deps.household(query.householdId).settings.baseCurrency;
      const accounts = deps.accounts
        .filter((a) => a.householdId === query.householdId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
      const out: NetWorthPointRow[] = [];
      for (const onDate of [...new Set(query.dates)].sort()) {
        for (const a of accounts) {
          let balance = a.openingBalance.amount;
          for (const t of deps.transactions) {
            if (t.accountId !== a.id || t.deletedAt !== null || t.localDate > onDate) continue;
            balance += t.type === 'income' ? t.amount.amount : -t.amount.amount;
          }
          for (const tr of deps.transfers) {
            if (tr.deletedAt !== null || tr.localDate > onDate) continue;
            if (tr.fromAccountId === a.id) balance -= tr.fromAmount.amount;
            if (tr.toAccountId === a.id) balance += tr.toAmount.amount;
          }
          out.push({
            onDate,
            accountId: a.id,
            currency: a.currency,
            balanceMinor: balance,
            valueMinor: convertMinor(balance, a.currency, target),
          });
        }
      }
      return Promise.resolve(out);
    },

    analyticsCurrencies(householdId) {
      const base = deps.household(householdId).settings.baseCurrency;
      const set = new Set<CurrencyCode>([base]);
      for (const a of deps.accounts) if (a.householdId === householdId) set.add(a.currency);
      for (const pair of Object.keys(deps.fxRates ?? {})) {
        for (const code of pair.split('/')) if (isCurrencyCode(code)) set.add(code);
      }
      const order = Object.keys(CURRENCIES);
      return Promise.resolve([...set].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    },
  };
}
