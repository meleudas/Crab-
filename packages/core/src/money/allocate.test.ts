import { describe, expect, it } from 'vitest';
import { InvalidAllocationError, allocate, money, splitEvenly, sum } from '../index.js';

const amounts = (xs: { amount: bigint }[]) => xs.map((x) => x.amount);

describe('allocate', () => {
  it('splits 1.00 UAH into three without losing a kopiyka', () => {
    const parts = allocate(money(100), [1, 1, 1]);
    expect(amounts(parts)).toEqual([34n, 33n, 33n]);
    expect(sum(parts)).toEqual(money(100));
  });

  it('distributes proportionally to weights (receipt line items)', () => {
    // Чек 1000,00 грн зі знижкою: позиції 700 і 350 (разом 1050) → пропорційно 1000.
    const parts = allocate(money(100000), [70000, 35000]);
    expect(amounts(parts)).toEqual([66667n, 33333n]);
    expect(sum(parts)).toEqual(money(100000));
  });

  it('gives leftover kopiyky to the largest remainders, ties by lower index', () => {
    expect(amounts(allocate(money(5), [1, 1, 1, 1]))).toEqual([2n, 1n, 1n, 1n]);
    expect(amounts(allocate(money(10), [1, 2]))).toEqual([3n, 7n]); // 3.33 / 6.67
  });

  it('supports zero weights (category with nothing)', () => {
    expect(amounts(allocate(money(100), [0, 1, 0]))).toEqual([0n, 100n, 0n]);
  });

  it('mirrors for negative totals (refunds)', () => {
    const parts = allocate(money(-100), [1, 1, 1]);
    expect(amounts(parts)).toEqual([-34n, -33n, -33n]);
    expect(sum(parts)).toEqual(money(-100));
  });

  it('preserves currency', () => {
    expect(allocate(money(101, 'USD'), [1, 1]).map((p) => p.currency)).toEqual(['USD', 'USD']);
  });

  it('handles very large totals', () => {
    const total = money(10n ** 25n + 1n);
    const parts = allocate(total, [1, 1, 1]);
    expect(sum(parts)).toEqual(total);
  });

  it('always sums to the total and stays within 1 kopiyka of the exact share (fuzz)', () => {
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let run = 0; run < 500; run++) {
      const total = BigInt(rand(2_000_000) - 1_000_000);
      const weights: bigint[] = Array.from({ length: 1 + rand(8) }, () => BigInt(rand(10_000)));
      if (!weights.some((w) => w !== 0n)) weights[0] = 1n;
      const weightSum = weights.reduce((a, b) => a + b, 0n);
      const parts = allocate(money(total), weights);
      expect(sum(parts).amount).toBe(total);
      parts.forEach((p, i) => {
        const exactTimesSum = total * (weights[i] ?? 0n);
        const diff = p.amount * weightSum - exactTimesSum;
        expect(diff < 0n ? -diff : diff).toBeLessThan(weightSum);
      });
    }
  });

  it('rejects invalid weights', () => {
    expect(() => allocate(money(100), [])).toThrow(InvalidAllocationError);
    expect(() => allocate(money(100), [0, 0])).toThrow(InvalidAllocationError);
    expect(() => allocate(money(100), [1, -1])).toThrow(InvalidAllocationError);
    expect(() => allocate(money(100), [0.5, 0.5])).toThrow(InvalidAllocationError);
  });
});

describe('splitEvenly', () => {
  it('splits a shared bill between two people', () => {
    expect(amounts(splitEvenly(money(12501), 2))).toEqual([6251n, 6250n]);
  });

  it('rejects non-positive part counts', () => {
    expect(() => splitEvenly(money(100), 0)).toThrow(InvalidAllocationError);
    expect(() => splitEvenly(money(100), 1.5)).toThrow(InvalidAllocationError);
  });
});
