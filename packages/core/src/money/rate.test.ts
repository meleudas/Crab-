import { describe, expect, it } from 'vitest';
import { displayRate, invertRate, rateUnit } from './rate.js';

describe('rate helpers', () => {
  it('одиниця — іноземна валюта', () => {
    expect(rateUnit('UAH', 'USD', 'UAH')).toEqual({ unit: 'USD', quote: 'UAH', inverted: true });
    expect(rateUnit('USD', 'UAH', 'UAH')).toEqual({ unit: 'USD', quote: 'UAH', inverted: false });
    expect(rateUnit('USD', 'EUR', 'UAH')).toEqual({ unit: 'USD', quote: 'EUR', inverted: false });
  });

  it('invertRate: точно, без float', () => {
    expect(invertRate('45,2')).toBe('0.0221238938');
    expect(invertRate('4')).toBe('0.2500000000');
    expect(invertRate('0.0222')).toBe('45.0450450450');
    expect(invertRate('abc')).toBe('abc');
    expect(invertRate('0')).toBe('0');
  });

  it('displayRate показує грн за 1 $', () => {
    expect(displayRate('0.025', 'UAH', 'USD', 'UAH')).toEqual({
      value: '40',
      unit: 'USD',
      quote: 'UAH',
    });
    expect(displayRate('41.5', 'USD', 'UAH', 'UAH').value).toBe('41.5');
  });
});
