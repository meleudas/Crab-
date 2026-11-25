import { TtlCache } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { type NbuRateRow, cachedNbuRates } from './nbu-cache.js';

describe('cachedNbuRates', () => {
  it('вантажить курси один раз у межах TTL', async () => {
    const cache = new TtlCache();
    let loads = 0;
    const rows: NbuRateRow[] = [
      { baseCurrency: 'USD', quoteCurrency: 'UAH', rate: '41.5', rateDate: '2026-11-25' },
    ];
    const load = () => {
      loads += 1;
      return Promise.resolve(rows);
    };
    const a = await cachedNbuRates(cache, '2026-11-25', load);
    const b = await cachedNbuRates(cache, '2026-11-25', load);
    expect(a).toBe(b);
    expect(loads).toBe(1);
    await cachedNbuRates(cache, '2026-11-24', load);
    expect(loads).toBe(2);
  });
});
