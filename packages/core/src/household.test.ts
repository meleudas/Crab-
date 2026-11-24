import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HOUSEHOLD_SETTINGS,
  InvalidMonthStartDayError,
  InvalidTimeZoneError,
  UnknownCurrencyError,
  householdSettings,
} from './index.js';

describe('household settings', () => {
  it('defaults to UAH, Europe/Kyiv, calendar month', () => {
    expect(DEFAULT_HOUSEHOLD_SETTINGS).toEqual({
      baseCurrency: 'UAH',
      timeZone: 'Europe/Kyiv',
      monthStartDay: 1,
    });
    expect(householdSettings()).toEqual(DEFAULT_HOUSEHOLD_SETTINGS);
  });

  it('validates overrides', () => {
    expect(householdSettings({ baseCurrency: 'usd', timeZone: 'UTC', monthStartDay: 25 })).toEqual({
      baseCurrency: 'USD',
      timeZone: 'UTC',
      monthStartDay: 25,
    });
    expect(() => householdSettings({ baseCurrency: 'GBP' })).toThrow(UnknownCurrencyError);
    expect(() => householdSettings({ timeZone: 'Kyiv' })).toThrow(InvalidTimeZoneError);
    expect(() => householdSettings({ monthStartDay: 31 })).toThrow(InvalidMonthStartDayError);
  });
});
