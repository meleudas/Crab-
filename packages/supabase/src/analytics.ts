import {
  type AnalyticsFilter,
  type CurrencyCode,
  type FinanceRepository,
  type LocalDate,
  assertCurrencyCode,
} from '@crab/core';
import type { PostgrestError } from '@supabase/supabase-js';
import type { CrabSupabaseClient } from './repository.js';

type AnalyticsMethods = Pick<
  FinanceRepository,
  'analyticsTotals' | 'analyticsMerchants' | 'netWorthSeries' | 'analyticsCurrencies'
>;

/** SQL NULL для необовʼязкового аргументу RPC (генератор типів не знає про null). */
const SQL_NULL = null as unknown as string;

function filterArgs(f: AnalyticsFilter) {
  return {
    p_household_id: f.householdId,
    p_from: f.from,
    p_to: f.to,
    p_currency: f.currency ?? SQL_NULL,
    p_account_id: f.accountId ?? SQL_NULL,
    p_category_ids: f.categoryIds ? [...f.categoryIds] : (SQL_NULL as unknown as string[]),
    p_user_id: f.userId ?? SQL_NULL,
    p_is_shared: f.isShared ?? (SQL_NULL as unknown as boolean),
  };
}

/** Фаза 8: агрегати аналітики, net worth у часі, валюти показу — усе рахує БД. */
export function createSupabaseAnalytics(
  client: CrabSupabaseClient,
  h: { unwrap: <T>(result: { data: T; error: PostgrestError | null }) => NonNullable<T> },
): AnalyticsMethods {
  return {
    async analyticsTotals(filter) {
      const rows = h.unwrap(
        await client.rpc('analytics_totals', { ...filterArgs(filter), p_bucket: filter.bucket }),
      );
      return rows.map((r) => ({
        bucket: r.bucket as LocalDate,
        type: r.type,
        categoryId: (r.category_id as string | null) ?? null,
        totalMinor: BigInt(r.total_minor),
        count: r.tx_count,
        missing: r.missing_count,
      }));
    },
    async analyticsMerchants(filter) {
      const rows = h.unwrap(
        await client.rpc('analytics_merchants', {
          ...filterArgs(filter),
          p_limit: filter.limit ?? 10,
        }),
      );
      return rows.map((r) => ({
        merchant: r.merchant,
        totalMinor: BigInt(r.total_minor),
        count: r.tx_count,
        missing: r.missing_count,
      }));
    },
    async netWorthSeries(query) {
      if (query.dates.length === 0) return [];
      const rows = h.unwrap(
        await client.rpc('net_worth_series', {
          p_household_id: query.householdId,
          p_dates: [...query.dates],
          p_currency: query.currency ?? SQL_NULL,
        }),
      );
      return rows.map((r) => ({
        onDate: r.on_date as LocalDate,
        accountId: r.account_id,
        currency: assertCurrencyCode(r.currency),
        balanceMinor: BigInt(r.balance_minor),
        valueMinor: (r.value_minor as number | null) === null ? null : BigInt(r.value_minor),
      }));
    },
    async analyticsCurrencies(householdId) {
      const rows = h.unwrap(
        await client.rpc('analytics_currencies', { p_household_id: householdId }),
      );
      const codes: CurrencyCode[] = [];
      for (const r of rows) {
        try {
          codes.push(assertCurrencyCode(r.code.trim()));
        } catch {
          // валюта є в БД, але ядро її не знає — пропускаємо
        }
      }
      const order = ['UAH', 'USD', 'EUR', 'PLN'];
      return [...new Set(codes)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    },
  };
}
