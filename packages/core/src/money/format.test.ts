import { describe, expect, it } from 'vitest';
import { formatMoney, money, parseMoney } from '../index.js';

const NB = '\u00A0';

describe('formatMoney', () => {
  it('formats UAH in uk by default', () => {
    expect(formatMoney(money(125000n))).toBe(`1${NB}250,00${NB}грн`);
    expect(formatMoney(money(6550n))).toBe(`65,50${NB}грн`);
    expect(formatMoney(money(5n))).toBe(`0,05${NB}грн`);
    expect(formatMoney(money(0n))).toBe(`0,00${NB}грн`);
    expect(formatMoney(money(100000000n))).toBe(`1${NB}000${NB}000,00${NB}грн`);
  });

  it('formats USD in uk', () => {
    expect(formatMoney(money(1250n, 'USD'))).toBe(`12,50${NB}$`);
  });

  it('formats in en', () => {
    expect(formatMoney(money(125000n), { locale: 'en' })).toBe('₴1,250.00');
    expect(formatMoney(money(1250n, 'USD'), { locale: 'en' })).toBe('$12.50');
    expect(formatMoney(money(-1250n, 'USD'), { locale: 'en' })).toBe('-$12.50');
  });

  it('formats negatives', () => {
    expect(formatMoney(money(-6550n))).toBe(`-65,50${NB}грн`);
    expect(formatMoney(money(-1n))).toBe(`-0,01${NB}грн`);
  });

  it('supports code display, no display and auto fraction', () => {
    expect(formatMoney(money(125000n), { display: 'code' })).toBe(`1${NB}250,00${NB}UAH`);
    expect(formatMoney(money(125000n), { display: 'code', locale: 'en' })).toBe(`UAH${NB}1,250.00`);
    expect(formatMoney(money(125000n), { display: 'none' })).toBe(`1${NB}250,00`);
    expect(formatMoney(money(6500n), { fraction: 'auto' })).toBe(`65${NB}грн`);
    expect(formatMoney(money(6550n), { fraction: 'auto' })).toBe(`65,50${NB}грн`);
  });

  it('formats huge values exactly', () => {
    expect(formatMoney(money(123456789012345678901n), { locale: 'en', display: 'none' })).toBe(
      '1,234,567,890,123,456,789.01',
    );
  });

  it('round-trips with parseMoney', () => {
    for (const amount of [0n, 1n, -1n, 99n, 6550n, 125000n, -987654321n, 10n ** 20n]) {
      for (const currency of ['UAH', 'USD'] as const) {
        for (const locale of ['uk', 'en'] as const) {
          const m = money(amount, currency);
          expect(parseMoney(formatMoney(m, { locale }))).toEqual(m);
        }
      }
    }
  });
});
