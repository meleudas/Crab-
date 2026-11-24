import { Temporal } from 'temporal-polyfill';
import { DomainError } from '../errors.js';

/** Момент часу (UTC). У Postgres — `timestamptz`. */
export type Instant = Temporal.Instant;

/** Те, що можна перетворити на Instant: ISO-рядок з офсетом/Z, Date, epoch ms або Instant. */
export type InstantInput = Instant | Date | string | number;

export class InvalidInstantError extends DomainError {
  constructor(readonly input: unknown) {
    super('INVALID_INSTANT', `Invalid instant: ${String(input)}`);
  }
}

export function toInstant(input: InstantInput): Instant {
  try {
    if (input instanceof Temporal.Instant) return input;
    if (input instanceof Date) {
      const ms = input.getTime();
      if (Number.isNaN(ms)) throw new InvalidInstantError(input);
      return Temporal.Instant.fromEpochMilliseconds(ms);
    }
    if (typeof input === 'number') {
      if (!Number.isSafeInteger(input)) throw new InvalidInstantError(input);
      return Temporal.Instant.fromEpochMilliseconds(input);
    }
    // Рядок без офсету (локальний час) навмисно відхиляється: момент завжди має бути однозначним.
    return Temporal.Instant.from(input);
  } catch (error) {
    if (error instanceof InvalidInstantError) throw error;
    throw new InvalidInstantError(input);
  }
}

/** ISO 8601 в UTC (`2026-11-24T10:00:00Z`) — для збереження і API. */
export function instantToISO(input: InstantInput): string {
  return toInstant(input).toString();
}

export function now(): Instant {
  return Temporal.Now.instant();
}
