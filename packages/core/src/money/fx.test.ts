import { describe, expect, it } from 'vitest';
import {
  CurrencyMismatchError,
  InvalidFxRateError,
  convert,
  createFxRateSnapshot,
  money,
} from '../index.js';

const usdUah = createFxRateSnapshot({
  base: 'USD',
  quote: 'UAH',
  rate: '41.2345',
  asOf: '2026-11-24',
  source: 'nbu',
});

describe('createFxRateSnapshot', () => {
  it('creates an immutable snapshot', () => {
    expect(usdUah).toEqual({
      base: 'USD',
      quote: 'UAH',
      rate: '41.2345',
      asOf: '2026-11-24',
      source: 'nbu',
    });
    expect(Object.isFrozen(usdUah)).toBe(true);
  });

  it('rejects invalid rates and same-currency pairs', () => {
    const base = { base: 'USD', quote: 'UAH', asOf: '2026-11-24' };
    for (const rate of ['0', '0.000', '-41', '41,23', 'abc', '1e3', '', '1.1234567890123']) {
      expect(() => createFxRateSnapshot({ ...base, rate })).toThrow(InvalidFxRateError);
    }
    expect(() =>
      createFxRateSnapshot({ base: 'UAH', quote: 'UAH', rate: '1', asOf: '2026-11-24' }),
    ).toThrow(InvalidFxRateError);
  });
});

describe('convert', () => {
  it('converts base → quote (USD → UAH)', () => {
    expect(convert(money(10000n, 'USD'), usdUah)).toEqual(money(412345n, 'UAH')); // 100 $ → 4123,45 грн
    expect(convert(money(1n, 'USD'), usdUah)).toEqual(money(41n, 'UAH')); // 41,2345 коп → 41
    expect(convert(money(700000n, 'USD'), usdUah)).toEqual(money(28864150n, 'UAH')); // 7000 $
  });

  it('converts quote → base (UAH → USD) by dividing', () => {
    // 1000 грн / 41.2345 = 24.2515… $ → 24,25 $
    expect(convert(money(100000n, 'UAH'), usdUah)).toEqual(money(2425n, 'USD'));
  });

  it('handles negatives symmetrically', () => {
    expect(convert(money(-10000n, 'USD'), usdUah)).toEqual(money(-412345n, 'UAH'));
    expect(convert(money(-1n, 'USD'), usdUah)).toEqual(money(-41n, 'UAH'));
  });

  it('rounds half-even by default, other modes on request', () => {
    const rate = createFxRateSnapshot({ base: 'USD', quote: 'UAH', rate: '0.125', asOf: 'x' });
    // 4 цента × 0.125 = 0.5 коп; 12 × 0.125 = 1.5 коп; 20 × 0.125 = 2.5 коп
    expect(convert(money(4n, 'USD'), rate).amount).toBe(0n);
    expect(convert(money(12n, 'USD'), rate).amount).toBe(2n);
    expect(convert(money(20n, 'USD'), rate).amount).toBe(2n);
    expect(convert(money(4n, 'USD'), rate, { rounding: 'half-up' }).amount).toBe(1n);
    expect(convert(money(20n, 'USD'), rate, { rounding: 'half-up' }).amount).toBe(3n);
    expect(convert(money(-4n, 'USD'), rate, { rounding: 'half-up' }).amount).toBe(-1n);
    expect(convert(money(1n, 'USD'), rate, { rounding: 'ceil' }).amount).toBe(1n);
    expect(convert(money(7n, 'USD'), rate, { rounding: 'floor' }).amount).toBe(0n);
  });

  it('is exact for large amounts (no float)', () => {
    const big = money(10n ** 20n + 1n, 'USD');
    expect(convert(big, usdUah).amount).toBe(((10n ** 20n + 1n) * 412345n) / 10000n + 0n);
  });

  it('applies the snapshot as given, never a newer rate', () => {
    const older = createFxRateSnapshot({
      base: 'USD',
      quote: 'UAH',
      rate: '39.5',
      asOf: '2026-01-01',
    });
    expect(convert(money(100n, 'USD'), older)).toEqual(money(3950n, 'UAH'));
  });

  it('throws when the money currency is not in the pair', () => {
    const fake = { base: 'USD', quote: 'USD', rate: '1', asOf: 'x' } as const;
    expect(() => convert(money(100n, 'UAH'), fake)).toThrow(CurrencyMismatchError);
  });
});
