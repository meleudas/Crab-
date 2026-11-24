import { describe, expect, it } from 'vitest';
import { MoneyParseError, money, parseMoney, tryParseMoney } from '../index.js';

describe('parseMoney', () => {
  const ok: [string, bigint, 'UAH' | 'USD'][] = [
    ['1250', 125000n, 'UAH'],
    ['65', 6500n, 'UAH'],
    ['0', 0n, 'UAH'],
    ['65.50', 6550n, 'UAH'],
    ['65,50', 6550n, 'UAH'],
    ['65,5', 6550n, 'UAH'],
    ['65.05', 6505n, 'UAH'],
    ['0,01', 1n, 'UAH'],
    ['1 250,00', 125000n, 'UAH'],
    ['1\u00A0250,00', 125000n, 'UAH'], // NBSP
    ['1\u202F250,00', 125000n, 'UAH'], // narrow NBSP (як у Intl uk-UA)
    ['1 250.00', 125000n, 'UAH'],
    ['1 250', 125000n, 'UAH'],
    ['1 000 000', 100000000n, 'UAH'],
    ["1'250.50", 125050n, 'UAH'],
    ['1,250.00', 125000n, 'UAH'], // en
    ['1.250,00', 125000n, 'UAH'], // de/uk-style
    ['1.250.000', 125000000n, 'UAH'],
    ['1,250,000', 125000000n, 'UAH'],
    ['65 грн', 6500n, 'UAH'],
    ['65грн', 6500n, 'UAH'],
    ['65 грн.', 6500n, 'UAH'],
    ['65 ГРН', 6500n, 'UAH'],
    ['1 250,00 грн', 125000n, 'UAH'],
    ['240 гривень', 24000n, 'UAH'],
    ['₴65', 6500n, 'UAH'],
    ['65 ₴', 6500n, 'UAH'],
    ['65 uah', 6500n, 'UAH'],
    ['$12.50', 1250n, 'USD'],
    ['12.50$', 1250n, 'USD'],
    ['12 usd', 1200n, 'USD'],
    ['USD 12', 1200n, 'USD'],
    ['100 доларів', 10000n, 'USD'],
    ['20 баксів', 2000n, 'USD'],
    ['  65  ', 6500n, 'UAH'],
    ['-65', -6500n, 'UAH'],
    ['−65 грн', -6500n, 'UAH'], // U+2212
    ['-$12.50', -1250n, 'USD'],
    ['$-12.50', -1250n, 'USD'],
    ['999999999999999999.99', 99999999999999999999n, 'UAH'],
  ];

  for (const [input, amount, currency] of ok) {
    it(`parses ${JSON.stringify(input)}`, () => {
      expect(parseMoney(input)).toEqual(money(amount, currency));
    });
  }

  it('uses defaultCurrency when none is given in the string', () => {
    expect(parseMoney('12.5', { defaultCurrency: 'USD' })).toEqual(money(1250n, 'USD'));
    expect(parseMoney('12.5 грн', { defaultCurrency: 'USD' })).toEqual(money(1250n, 'UAH'));
  });

  const bad: [string, string][] = [
    ['', 'EMPTY'],
    ['   ', 'EMPTY'],
    ['abc', 'INVALID_FORMAT'],
    ['грн', 'INVALID_FORMAT'],
    ['65.', 'INVALID_FORMAT'],
    ['.50', 'INVALID_FORMAT'],
    ['1 25', 'INVALID_FORMAT'],
    ['12 50 00', 'INVALID_FORMAT'],
    ['1,2,3.4.5', 'INVALID_FORMAT'],
    ['1e5', 'INVALID_FORMAT'],
    ['65.505', 'AMBIGUOUS_SEPARATOR'],
    ['1,250', 'AMBIGUOUS_SEPARATOR'],
    ['1.250', 'AMBIGUOUS_SEPARATOR'],
    ['65.5055', 'TOO_MANY_DECIMALS'],
    ['1 250,001', 'AMBIGUOUS_SEPARATOR'],
    ['1,250.001', 'TOO_MANY_DECIMALS'],
    ['$65 грн', 'CONFLICTING_CURRENCY'],
  ];

  for (const [input, reason] of bad) {
    it(`rejects ${JSON.stringify(input)} with ${reason}`, () => {
      try {
        parseMoney(input);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(MoneyParseError);
        expect((error as MoneyParseError).reason).toBe(reason);
      }
    });
  }

  it('tryParseMoney returns null instead of throwing', () => {
    expect(tryParseMoney('кава')).toBeNull();
    expect(tryParseMoney('65')).toEqual(money(6500n));
  });
});
