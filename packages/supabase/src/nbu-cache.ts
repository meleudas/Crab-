import { LOOKUP_TTL, type TtlCache } from '@crab/core';
import type { CrabSupabaseClient } from './repository.js';

export interface NbuRateRow {
  readonly baseCurrency: string;
  readonly quoteCurrency: string;
  readonly rate: string;
  readonly rateDate: string;
}

/**
 * Курси НБУ на дату з кешем isolate (TTL 1 год). Пише cron двічі на добу;
 * повторні звернення з тієї ж Edge-ізоляти не ходять у БД.
 */
export function cachedNbuRates(
  cache: TtlCache,
  date: string,
  load: () => Promise<readonly NbuRateRow[]>,
): Promise<readonly NbuRateRow[]> {
  return cache.getOrSet(`nbu:${date}`, LOOKUP_TTL.nbuRates, load);
}

export async function fetchNbuRates(
  client: CrabSupabaseClient,
  date: string,
): Promise<readonly NbuRateRow[]> {
  const { data, error } = await client
    .from('fx_rates')
    .select('base_currency, quote_currency, rate, rate_date')
    .eq('source', 'nbu')
    .is('household_id', null)
    .eq('rate_date', date);
  if (error) throw error;
  return data.map((r) => ({
    baseCurrency: r.base_currency,
    quoteCurrency: r.quote_currency,
    rate: String(r.rate),
    rateDate: r.rate_date,
  }));
}

export function loadNbuRates(
  client: CrabSupabaseClient,
  cache: TtlCache,
  date: string,
): Promise<readonly NbuRateRow[]> {
  return cachedNbuRates(cache, date, () => fetchNbuRates(client, date));
}
