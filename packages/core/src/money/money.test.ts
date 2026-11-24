import { describe, expect, it } from 'vitest';
import {
  CurrencyMismatchError,
  InvalidAmountError,
  UnknownCurrencyError,
  abs,
  add,
  assertFitsPostgresBigint,
  compare,
  equals,
  greaterThan,
  isNegative,
  isZero,
  lessThan,
  max,
  min,
  money,
  moneyFromJSON,
  moneyToJSON,
  multiply,
  negate,
  subtract,
  sum,
  zero,
} from '../index.js';

const uah = (n: bigint | number) => money(n, 'UAH');
const usd = (n: bigint | number) => money(n, 'USD');

describe('money()', () => {
  it('stores integer minor units as bigint, UAH by default', () => {
    const m = money(6550);
    expect(m.amount).toBe(6550n);
    expect(m.currency).toBe('UAH');
  });

  it('accepts bigint, safe integer number and integer string', () => {
    expect(money(1n).amount).toBe(1n);
    expect(money(-42).amount).toBe(-42n);
    expect(money('123456789012345678901234567890').amount).toBe(123456789012345678901234567890n);
  });

  it('rejects floats, unsafe numbers and non-integer strings', () => {
    expect(() => money(65.5)).toThrow(InvalidAmountError);
    expect(() => money(0.1 + 0.2)).toThrow(InvalidAmountError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1)).toThrow(InvalidAmountError);
    expect(() => money(Number.NaN)).toThrow(InvalidAmountError);
    expect(() => money('65.50')).toThrow(InvalidAmountError);
  });

  it('normalizes and validates currency codes', () => {
    expect(money(1, 'usd').currency).toBe('USD');
    expect(() => money(1, 'GBP')).toThrow(UnknownCurrencyError);
  });

  it('is immutable', () => {
    const m = uah(100);
    expect(Object.isFrozen(m)).toBe(true);
  });
});

describe('arithmetic', () => {
  it('adds and subtracts exactly (no float drift)', () => {
    // 0.1 + 0.2 у float ≠ 0.3; у копійках — рівно 30.
    expect(add(uah(10), uah(20))).toEqual(uah(30));
    expect(subtract(uah(30), uah(45))).toEqual(uah(-15));
  });

  it('keeps balance exact over many operations (balance does not drift)', () => {
    let balance = uah(0);
    for (let i = 0; i < 10_000; i++) balance = add(balance, uah(1)); // 10 000 × 0,01 грн
    for (let i = 0; i < 3_333; i++) balance = subtract(balance, uah(3));
    expect(balance).toEqual(uah(1));
  });

  it('negates and takes absolute value', () => {
    expect(negate(uah(500))).toEqual(uah(-500));
    expect(negate(uah(-500))).toEqual(uah(500));
    expect(negate(uah(0)).amount).toBe(0n);
    expect(abs(uah(-7))).toEqual(uah(7));
    expect(abs(uah(7))).toEqual(uah(7));
  });

  it('multiplies by integers only', () => {
    expect(multiply(uah(6550), 3)).toEqual(uah(19650));
    expect(multiply(uah(6550), -2n)).toEqual(uah(-13100));
    expect(() => multiply(uah(100), 1.5)).toThrow(InvalidAmountError);
  });

  it('sums lists, empty list gives zero', () => {
    expect(sum([uah(100), uah(250), uah(-50)])).toEqual(uah(300));
    expect(sum([])).toEqual(zero('UAH'));
    expect(sum([], 'USD')).toEqual(zero('USD'));
  });

  it('handles values far beyond Number.MAX_SAFE_INTEGER', () => {
    const big = money(2n ** 70n);
    expect(add(big, big).amount).toBe(2n ** 71n);
    expect(subtract(big, uah(1)).amount).toBe(2n ** 70n - 1n);
  });

  it('checks Postgres bigint bounds', () => {
    expect(() => {
      assertFitsPostgresBigint(uah(9_223_372_036_854_775_807n));
    }).not.toThrow();
    expect(() => {
      assertFitsPostgresBigint(uah(9_223_372_036_854_775_808n));
    }).toThrow(InvalidAmountError);
    expect(() => {
      assertFitsPostgresBigint(uah(-9_223_372_036_854_775_809n));
    }).toThrow(InvalidAmountError);
  });
});

describe('currency mismatch', () => {
  it('throws on every binary operation with different currencies', () => {
    expect(() => add(uah(1), usd(1))).toThrow(CurrencyMismatchError);
    expect(() => subtract(uah(1), usd(1))).toThrow(CurrencyMismatchError);
    expect(() => compare(uah(1), usd(1))).toThrow(CurrencyMismatchError);
    expect(() => sum([uah(1), usd(1)])).toThrow(CurrencyMismatchError);
    expect(() => min(uah(1), usd(1))).toThrow(CurrencyMismatchError);
  });

  it('exposes both currencies and a stable error code', () => {
    try {
      add(uah(1), usd(1));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CurrencyMismatchError);
      const e = error as CurrencyMismatchError;
      expect(e.code).toBe('CURRENCY_MISMATCH');
      expect([e.left, e.right]).toEqual(['UAH', 'USD']);
    }
  });

  it('equals() is false (not an error) for different currencies', () => {
    expect(equals(uah(100), usd(100))).toBe(false);
  });
});

describe('comparison', () => {
  it('compares, including negatives', () => {
    expect(compare(uah(1), uah(2))).toBe(-1);
    expect(compare(uah(2), uah(2))).toBe(0);
    expect(compare(uah(-1), uah(-2))).toBe(1);
    expect(greaterThan(uah(0), uah(-1))).toBe(true);
    expect(lessThan(uah(-100), uah(0))).toBe(true);
    expect(min(uah(5), uah(-5))).toEqual(uah(-5));
    expect(max(uah(5), uah(-5))).toEqual(uah(5));
    expect(isZero(uah(0))).toBe(true);
    expect(isNegative(uah(-1))).toBe(true);
  });
});

describe('JSON', () => {
  it('round-trips through a string amount without precision loss', () => {
    const m = money(123456789012345678901n, 'USD');
    const json = JSON.parse(JSON.stringify(moneyToJSON(m))) as ReturnType<typeof moneyToJSON>;
    expect(json).toEqual({ amount: '123456789012345678901', currency: 'USD' });
    expect(moneyFromJSON(json)).toEqual(m);
  });
});
