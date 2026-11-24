import { describe, expect, it } from 'vitest';
import { type RoundingMode, divRound } from '../index.js';

describe('divRound', () => {
  const cases: [bigint, bigint, Record<RoundingMode, bigint>][] = [
    // numerator, denominator, expected per mode
    [5n, 2n, { 'half-even': 2n, 'half-up': 3n, floor: 2n, ceil: 3n, trunc: 2n }], // 2.5
    [7n, 2n, { 'half-even': 4n, 'half-up': 4n, floor: 3n, ceil: 4n, trunc: 3n }], // 3.5
    [-5n, 2n, { 'half-even': -2n, 'half-up': -3n, floor: -3n, ceil: -2n, trunc: -2n }], // -2.5
    [-7n, 2n, { 'half-even': -4n, 'half-up': -4n, floor: -4n, ceil: -3n, trunc: -3n }], // -3.5
    [10n, 3n, { 'half-even': 3n, 'half-up': 3n, floor: 3n, ceil: 4n, trunc: 3n }], // 3.33
    [20n, 3n, { 'half-even': 7n, 'half-up': 7n, floor: 6n, ceil: 7n, trunc: 6n }], // 6.67
    [-20n, 3n, { 'half-even': -7n, 'half-up': -7n, floor: -7n, ceil: -6n, trunc: -6n }],
    [6n, 3n, { 'half-even': 2n, 'half-up': 2n, floor: 2n, ceil: 2n, trunc: 2n }], // exact
  ];

  for (const [n, d, expected] of cases) {
    for (const mode of Object.keys(expected) as RoundingMode[]) {
      it(`${n.toString()}/${d.toString()} ${mode} → ${expected[mode].toString()}`, () => {
        expect(divRound(n, d, mode)).toBe(expected[mode]);
      });
    }
  }

  it('defaults to half-even and handles negative denominators', () => {
    expect(divRound(5n, 2n)).toBe(2n);
    expect(divRound(5n, -2n)).toBe(-2n);
    expect(divRound(-5n, -2n)).toBe(2n);
  });

  it('throws on division by zero', () => {
    expect(() => divRound(1n, 0n)).toThrow(RangeError);
  });
});
