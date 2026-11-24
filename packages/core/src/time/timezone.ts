import { DomainError } from '../errors.js';

/** Таймзона household за замовчуванням (IANA). */
export const DEFAULT_TIME_ZONE = 'Europe/Kyiv';

/** IANA-ідентифікатор таймзони, перевірений `assertTimeZone`. */
export type TimeZoneId = string & { readonly __brand: 'TimeZoneId' };

export class InvalidTimeZoneError extends DomainError {
  constructor(readonly timeZone: string) {
    super('INVALID_TIME_ZONE', `Unknown IANA time zone: ${timeZone}`);
  }
}

/** Перевіряє IANA-ідентифікатор (через Intl), включно з аліасами на кшталт Europe/Kiev. */
export function assertTimeZone(timeZone: string): TimeZoneId {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    throw new InvalidTimeZoneError(timeZone);
  }
  return timeZone as TimeZoneId;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    assertTimeZone(timeZone);
    return true;
  } catch {
    return false;
  }
}
