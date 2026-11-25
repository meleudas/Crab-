import { DomainError } from '../errors.js';
import type { Instant } from './instant.js';
import { type LocalDate, startOfLocalDay, toPlainDate } from './local-date.js';
import { DEFAULT_TIME_ZONE } from './timezone.js';

/**
 * Бюджетний місяць household. Може починатися не 1-го числа (наприклад, з дня зарплати).
 * `start` включно, `end` — НЕ включно (напіввідкритий інтервал).
 * `key` (`YYYY-MM`) — місяць, у якому період ЗАКІНЧУЄТЬСЯ (місяць останнього дня періоду):
 * 25.10–24.11 → `2026-11` («листопадовий бюджет»). Для старту з 1-го числа це просто календарний місяць.
 */
export interface HouseholdMonth {
  readonly key: string;
  readonly start: LocalDate;
  readonly end: LocalDate;
}

export class InvalidMonthStartDayError extends DomainError {
  constructor(readonly day: number) {
    super(
      'INVALID_MONTH_START_DAY',
      `Month start day must be an integer 1..28, got ${String(day)}`,
    );
  }
}

/** Обмежуємо 1..28, щоб період існував у кожному місяці (без «31 лютого»). */
export function assertMonthStartDay(day: number): number {
  if (!Number.isInteger(day) || day < 1 || day > 28) throw new InvalidMonthStartDayError(day);
  return day;
}

function periodStartingIn(year: number, month: number, startDay: number): HouseholdMonth {
  const start = toPlainDate(
    `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01` as LocalDate,
  ).with({ day: startDay });
  const end = start.add({ months: 1 });
  const lastDay = end.subtract({ days: 1 });
  return Object.freeze({
    key: `${String(lastDay.year).padStart(4, '0')}-${String(lastDay.month).padStart(2, '0')}`,
    start: start.toString() as LocalDate,
    end: end.toString() as LocalDate,
  });
}

/** Бюджетний місяць, до якого належить локальна дата. */
export function householdMonthOf(date: LocalDate, monthStartDay = 1): HouseholdMonth {
  const startDay = assertMonthStartDay(monthStartDay);
  const d = toPlainDate(date);
  if (d.day >= startDay) return periodStartingIn(d.year, d.month, startDay);
  const prev = d.subtract({ months: 1 });
  return periodStartingIn(prev.year, prev.month, startDay);
}

/** Бюджетний місяць за ключем `YYYY-MM` (місяць, у якому період закінчується). */
export function householdMonthByKey(key: string, monthStartDay = 1): HouseholdMonth {
  const match = /^(\d{4})-(\d{2})$/.exec(key);
  const month = Number(match?.[2]);
  if (!match || month < 1 || month > 12) {
    throw new DomainError('INVALID_MONTH_KEY', `Invalid month key (expected YYYY-MM): ${key}`);
  }
  const startDay = assertMonthStartDay(monthStartDay);
  const year = Number(match[1]);
  if (startDay === 1) return periodStartingIn(year, month, startDay);
  // Період, що закінчується в місяці `key`, починається в попередньому місяці.
  return month === 1
    ? periodStartingIn(year - 1, 12, startDay)
    : periodStartingIn(year, month - 1, startDay);
}

export function nextHouseholdMonth(period: HouseholdMonth, monthStartDay = 1): HouseholdMonth {
  return householdMonthOf(period.end, monthStartDay);
}

export function previousHouseholdMonth(period: HouseholdMonth, monthStartDay = 1): HouseholdMonth {
  return householdMonthOf(
    toPlainDate(period.start).subtract({ days: 1 }).toString() as LocalDate,
    monthStartDay,
  );
}

export function isInHouseholdMonth(date: LocalDate, period: HouseholdMonth): boolean {
  return date >= period.start && date < period.end; // ISO-дати порівнюються лексикографічно
}

/**
 * Межі періоду як моменти [from, to) у таймзоні household — для запитів по `occurred_at`.
 * Для групування краще фільтрувати по `local_date` між `start` і `end`.
 */
export function householdMonthRange(
  period: HouseholdMonth,
  timeZone: string = DEFAULT_TIME_ZONE,
): { from: Instant; to: Instant } {
  return {
    from: startOfLocalDay(period.start, timeZone),
    to: startOfLocalDay(period.end, timeZone),
  };
}
