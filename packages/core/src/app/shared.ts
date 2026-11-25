import type { CurrencyCode } from '../money/currency.js';
import { InvalidFxRateError, createFxRateSnapshot } from '../money/fx.js';
import { type Money, isPositive } from '../money/money.js';
import { MoneyParseError, parseMoney } from '../money/parse.js';
import { type InstantInput, instantToISO, toInstant } from '../time/instant.js';
import {
  type LocalDate,
  instantAtLocalTime,
  localDateOf,
  parseLocalDate,
} from '../time/local-date.js';
import { type HouseholdMonth, householdMonthByKey, householdMonthOf } from '../time/period.js';
import { NotFoundError, ValidationError } from './errors.js';
import type { Account, Household } from './model.js';
import type { FinanceRepository } from './ports.js';

/** Спільні для сервісів правила валідації вводу (транзакції, перекази, бюджети). */

export function cleanText(
  value: string | null | undefined,
  field: string,
  max: number,
): string | null {
  if (value === undefined || value === null) return null;
  const v = value.trim().replace(/\s+/g, ' ');
  if (v.length > max) throw new ValidationError(field, 'too_long');
  return v === '' ? null : v;
}

/** Сума користувача (`65,50`, `1 250 грн`) або Money → додатна сума у валюті `currency`. */
export function parsePositiveAmount(
  amount: Money | string,
  currency: CurrencyCode,
  field = 'amount',
): Money {
  let m: Money;
  if (typeof amount === 'string') {
    try {
      m = parseMoney(amount, { defaultCurrency: currency });
    } catch (error) {
      if (error instanceof MoneyParseError)
        throw new ValidationError(field, error.reason.toLowerCase());
      throw error;
    }
  } else {
    m = amount;
  }
  if (m.currency !== currency) throw new ValidationError(field, 'currency_mismatch');
  if (!isPositive(m)) throw new ValidationError(field, 'not_positive');
  return m;
}

/** Ручний курс «quote за 1 base»: кома як десятковий роздільник допускається. */
export function validateRate(
  rate: string,
  base: CurrencyCode,
  quote: CurrencyCode,
  field = 'fxRate',
): string {
  try {
    return createFxRateSnapshot({
      base,
      quote,
      rate: rate.trim().replace(',', '.'),
      asOf: 'manual',
    }).rate;
  } catch (error) {
    if (error instanceof InvalidFxRateError) throw new ValidationError(field, 'invalid');
    throw error;
  }
}

/**
 * Момент і локальна дата операції. Точний момент (бот) → дата в таймзоні household;
 * лише дата (web) → 12:00 локального дня, а для сьогодні — «зараз».
 */
export function resolveWhen(
  input: { occurredAt?: InstantInput; localDate?: LocalDate | string },
  household: Household,
  at: InstantInput,
): { occurredAt: string; localDate: LocalDate } {
  const tz = household.settings.timeZone;
  if (input.occurredAt !== undefined) {
    let instant;
    try {
      instant = toInstant(input.occurredAt);
    } catch {
      throw new ValidationError('occurredAt', 'invalid');
    }
    return { occurredAt: instant.toString(), localDate: localDateOf(instant, tz) };
  }
  const today = localDateOf(at, tz);
  if (input.localDate === undefined) return { occurredAt: instantToISO(at), localDate: today };
  let date: LocalDate;
  try {
    date = parseLocalDate(input.localDate);
  } catch {
    throw new ValidationError('localDate', 'invalid');
  }
  return {
    occurredAt:
      date === today ? instantToISO(at) : instantAtLocalTime(date, '12:00', tz).toString(),
    localDate: date,
  };
}

export interface PeriodQuery {
  /** Ключ бюджетного місяця `YYYY-MM` (за замовчуванням — поточний). */
  monthKey?: string;
  /** Або довільний період [from, to). */
  from?: LocalDate;
  to?: LocalDate;
}

export interface ResolvedPeriod {
  from: LocalDate;
  to: LocalDate;
  month: HouseholdMonth | null;
}

export function resolvePeriod(
  household: Household,
  query: PeriodQuery,
  at: InstantInput,
): ResolvedPeriod {
  if (query.from !== undefined && query.to !== undefined) {
    if (query.from >= query.to) throw new ValidationError('to', 'before_from');
    return { from: query.from, to: query.to, month: null };
  }
  const startDay = household.settings.monthStartDay;
  let month: HouseholdMonth;
  try {
    month = query.monthKey
      ? householdMonthByKey(query.monthKey, startDay)
      : householdMonthOf(localDateOf(at, household.settings.timeZone), startDay);
  } catch {
    throw new ValidationError('monthKey', 'invalid');
  }
  return { from: month.start, to: month.end, month };
}

export async function loadHousehold(
  repo: FinanceRepository,
  householdId: string,
): Promise<Household> {
  const household = (await repo.listHouseholds()).find(
    (h) => h.id === householdId && h.deletedAt === null,
  );
  if (!household) throw new NotFoundError('Household not found');
  return household;
}

export function findActiveAccount(
  accounts: readonly Account[],
  id: string,
  field = 'accountId',
): Account {
  const account = accounts.find((a) => a.id === id);
  if (!account || account.archived) throw new ValidationError(field, 'not_found');
  return account;
}
