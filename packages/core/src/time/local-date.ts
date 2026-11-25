import { Temporal } from 'temporal-polyfill';
import { DomainError } from '../errors.js';
import { type Instant, type InstantInput, toInstant } from './instant.js';
import { DEFAULT_TIME_ZONE, assertTimeZone } from './timezone.js';

/**
 * Календарна дата household без часу і без таймзони: `YYYY-MM-DD`.
 * У Postgres — `date`. Використовується для групування (день/місяць), а не як момент.
 */
export type LocalDate = string & { readonly __brand: 'LocalDate' };

export class InvalidLocalDateError extends DomainError {
  constructor(readonly input: string) {
    super('INVALID_LOCAL_DATE', `Invalid local date (expected YYYY-MM-DD): ${input}`);
  }
}

export function parseLocalDate(input: string): LocalDate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) throw new InvalidLocalDateError(input);
  try {
    return Temporal.PlainDate.from(input, { overflow: 'reject' }).toString() as LocalDate;
  } catch {
    throw new InvalidLocalDateError(input);
  }
}

export function localDate(year: number, month: number, day: number): LocalDate {
  try {
    return Temporal.PlainDate.from(
      { year, month, day },
      { overflow: 'reject' },
    ).toString() as LocalDate;
  } catch {
    throw new InvalidLocalDateError(`${String(year)}-${String(month)}-${String(day)}`);
  }
}

export function toPlainDate(date: LocalDate): Temporal.PlainDate {
  return Temporal.PlainDate.from(date);
}

function fromPlainDate(date: Temporal.PlainDate): LocalDate {
  return date.toString() as LocalDate;
}

/** Локальна дата моменту в таймзоні household (за замовчуванням Europe/Kyiv). */
export function localDateOf(
  instant: InstantInput,
  timeZone: string = DEFAULT_TIME_ZONE,
): LocalDate {
  const tz = assertTimeZone(timeZone);
  return fromPlainDate(toInstant(instant).toZonedDateTimeISO(tz).toPlainDate());
}

/** Сьогоднішня локальна дата household. */
export function today(
  timeZone: string = DEFAULT_TIME_ZONE,
  at: InstantInput = Temporal.Now.instant(),
): LocalDate {
  return localDateOf(at, timeZone);
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return fromPlainDate(toPlainDate(date).add({ days }));
}

export function compareLocalDates(a: LocalDate, b: LocalDate): -1 | 0 | 1 {
  return Temporal.PlainDate.compare(toPlainDate(a), toPlainDate(b)) as -1 | 0 | 1;
}

/** Початок локального дня як момент. DST-коректно: якщо 00:00 не існує, береться перший валідний момент. */
export function startOfLocalDay(date: LocalDate, timeZone: string = DEFAULT_TIME_ZONE): Instant {
  const tz = assertTimeZone(timeZone);
  return toPlainDate(date).toZonedDateTime({ timeZone: tz }).toInstant();
}

/** Напіввідкритий діапазон [start, end) моментів локального дня (може тривати 23 або 25 год). */
export function localDayRange(
  date: LocalDate,
  timeZone: string = DEFAULT_TIME_ZONE,
): { start: Instant; end: Instant } {
  return {
    start: startOfLocalDay(date, timeZone),
    end: startOfLocalDay(addDays(date, 1), timeZone),
  };
}

/**
 * Пара «момент + локальна дата», яку зберігає кожна транзакція: `occurred_at timestamptz` +
 * `local_date date`. Локальна дата фіксується в момент запису в таймзоні household і
 * не перераховується, якщо household пізніше змінить таймзону.
 */
export interface Occurrence {
  readonly occurredAt: Instant;
  readonly localDate: LocalDate;
}

export function occurrenceOf(
  instant: InstantInput,
  timeZone: string = DEFAULT_TIME_ZONE,
): Occurrence {
  const occurredAt = toInstant(instant);
  return Object.freeze({ occurredAt, localDate: localDateOf(occurredAt, timeZone) });
}

/**
 * Момент для локальної дати й часу household (DST-коректно; неіснуючий час зсувається вперед).
 * Використовується, коли користувач вказав лише дату: транзакція «вчора» → вчора о 12:00.
 */
export function instantAtLocalTime(
  date: LocalDate,
  time = '12:00',
  timeZone: string = DEFAULT_TIME_ZONE,
): Instant {
  const tz = assertTimeZone(timeZone);
  return toPlainDate(date)
    .toZonedDateTime({ timeZone: tz, plainTime: Temporal.PlainTime.from(time) })
    .toInstant();
}
