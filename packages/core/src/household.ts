import { type CurrencyCode, DEFAULT_CURRENCY, assertCurrencyCode } from './money/currency.js';
import { DEFAULT_TIME_ZONE, type TimeZoneId, assertTimeZone } from './time/timezone.js';
import { assertMonthStartDay } from './time/period.js';

/**
 * Налаштування household (tenant), від яких залежать доменні розрахунки.
 * Ядро не знає про household_id, БД чи користувачів: воно отримує ці налаштування як параметри.
 */
export interface HouseholdSettings {
  readonly baseCurrency: CurrencyCode;
  readonly timeZone: TimeZoneId;
  /** День початку бюджетного місяця, 1..28. */
  readonly monthStartDay: number;
}

export const DEFAULT_HOUSEHOLD_SETTINGS: HouseholdSettings = Object.freeze({
  baseCurrency: DEFAULT_CURRENCY,
  timeZone: assertTimeZone(DEFAULT_TIME_ZONE),
  monthStartDay: 1,
});

export function householdSettings(
  input: Partial<Record<keyof HouseholdSettings, string | number>> = {},
): HouseholdSettings {
  return Object.freeze({
    baseCurrency: assertCurrencyCode(
      String(input.baseCurrency ?? DEFAULT_HOUSEHOLD_SETTINGS.baseCurrency),
    ),
    timeZone: assertTimeZone(String(input.timeZone ?? DEFAULT_HOUSEHOLD_SETTINGS.timeZone)),
    monthStartDay: assertMonthStartDay(
      Number(input.monthStartDay ?? DEFAULT_HOUSEHOLD_SETTINGS.monthStartDay),
    ),
  });
}
