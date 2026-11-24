import { describe, expect, it } from 'vitest';
import {
  InvalidInstantError,
  InvalidLocalDateError,
  InvalidTimeZoneError,
  addDays,
  assertTimeZone,
  compareLocalDates,
  instantToISO,
  localDate,
  localDateOf,
  localDayRange,
  occurrenceOf,
  parseLocalDate,
  startOfLocalDay,
  toInstant,
  today,
} from '../index.js';

const iso = (s: string) => instantToISO(s);

describe('instants', () => {
  it('accepts ISO strings with offset, Date and epoch ms; normalizes to UTC', () => {
    expect(iso('2026-11-24T12:00:00+02:00')).toBe('2026-11-24T10:00:00Z');
    expect(instantToISO(new Date('2026-11-24T10:00:00Z'))).toBe('2026-11-24T10:00:00Z');
    expect(instantToISO(Date.UTC(2026, 10, 24, 10))).toBe('2026-11-24T10:00:00Z');
  });

  it('rejects ambiguous local strings and garbage', () => {
    expect(() => toInstant('2026-11-24T12:00:00')).toThrow(InvalidInstantError);
    expect(() => toInstant('nope')).toThrow(InvalidInstantError);
    expect(() => toInstant(new Date('nope'))).toThrow(InvalidInstantError);
    expect(() => toInstant(1.5)).toThrow(InvalidInstantError);
  });
});

describe('time zones', () => {
  it('accepts Europe/Kyiv and the legacy Europe/Kiev alias', () => {
    expect(assertTimeZone('Europe/Kyiv')).toBe('Europe/Kyiv');
    expect(assertTimeZone('Europe/Kiev')).toBe('Europe/Kiev');
    expect(localDateOf('2026-11-23T22:30:00Z', 'Europe/Kiev')).toBe('2026-11-24');
  });

  it('rejects unknown zones', () => {
    expect(() => assertTimeZone('Mars/Olympus')).toThrow(InvalidTimeZoneError);
    expect(() => localDateOf('2026-11-24T00:00:00Z', 'Nope/Nope')).toThrow(InvalidTimeZoneError);
  });
});

describe('local dates', () => {
  it('validates YYYY-MM-DD', () => {
    expect(parseLocalDate('2026-02-28')).toBe('2026-02-28');
    expect(parseLocalDate('2028-02-29')).toBe('2028-02-29');
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-1', '24.11.2026', '']) {
      expect(() => parseLocalDate(bad)).toThrow(InvalidLocalDateError);
    }
    expect(localDate(2026, 11, 24)).toBe('2026-11-24');
    expect(() => localDate(2026, 2, 30)).toThrow(InvalidLocalDateError);
  });

  it('adds days across month/year/leap boundaries and compares', () => {
    expect(addDays(parseLocalDate('2026-12-31'), 1)).toBe('2027-01-01');
    expect(addDays(parseLocalDate('2028-03-01'), -1)).toBe('2028-02-29');
    expect(compareLocalDates(parseLocalDate('2026-01-02'), parseLocalDate('2026-01-10'))).toBe(-1);
  });
});

describe('localDateOf (Europe/Kyiv default)', () => {
  it('uses the household zone, not UTC, around midnight (winter, UTC+2)', () => {
    expect(localDateOf('2026-11-23T21:59:59Z')).toBe('2026-11-23');
    expect(localDateOf('2026-11-23T22:00:00Z')).toBe('2026-11-24');
    expect(localDateOf('2026-11-23T23:30:00Z')).toBe('2026-11-24'); // ще 23-тє в UTC
  });

  it('uses UTC+3 in summer', () => {
    expect(localDateOf('2026-07-01T20:59:59Z')).toBe('2026-07-01');
    expect(localDateOf('2026-07-01T21:00:00Z')).toBe('2026-07-02');
  });

  it('respects other household zones', () => {
    expect(localDateOf('2026-11-24T03:00:00Z', 'America/New_York')).toBe('2026-11-23');
    expect(localDateOf('2026-11-24T03:00:00Z', 'UTC')).toBe('2026-11-24');
    expect(localDateOf('2026-11-24T03:00:00Z', 'Asia/Tokyo')).toBe('2026-11-24');
  });

  it('today() is computed in the household zone', () => {
    expect(today('Europe/Kyiv', '2026-11-23T23:30:00Z')).toBe('2026-11-24');
    expect(today('UTC', '2026-11-23T23:30:00Z')).toBe('2026-11-23');
  });
});

describe('DST in Europe/Kyiv', () => {
  // 2026: перехід на літній час 29.03 о 03:00 → 04:00; на зимовий 25.10 о 04:00 → 03:00.
  it('spring-forward day is 23 hours long', () => {
    const { start, end } = localDayRange(parseLocalDate('2026-03-29'));
    expect(start.toString()).toBe('2026-03-28T22:00:00Z');
    expect(end.toString()).toBe('2026-03-29T21:00:00Z');
    expect(end.epochMilliseconds - start.epochMilliseconds).toBe(23 * 3600_000);
  });

  it('fall-back day is 25 hours long', () => {
    const { start, end } = localDayRange(parseLocalDate('2026-10-25'));
    expect(start.toString()).toBe('2026-10-24T21:00:00Z');
    expect(end.toString()).toBe('2026-10-25T22:00:00Z');
    expect(end.epochMilliseconds - start.epochMilliseconds).toBe(25 * 3600_000);
  });

  it('assigns instants around the transitions to the correct local date', () => {
    expect(localDateOf('2026-03-28T21:59:59Z')).toBe('2026-03-28');
    expect(localDateOf('2026-03-28T22:00:00Z')).toBe('2026-03-29');
    expect(localDateOf('2026-03-29T20:59:59Z')).toBe('2026-03-29');
    expect(localDateOf('2026-03-29T21:00:00Z')).toBe('2026-03-30');
    // Повторювана година 03:00–04:00 25.10 (01:00Z і 00:00Z) — обидва моменти того ж дня.
    expect(localDateOf('2026-10-25T00:30:00Z')).toBe('2026-10-25');
    expect(localDateOf('2026-10-25T01:30:00Z')).toBe('2026-10-25');
    expect(localDateOf('2026-10-25T21:59:59Z')).toBe('2026-10-25');
    expect(localDateOf('2026-10-25T22:00:00Z')).toBe('2026-10-26');
  });

  it('start of day is the first valid instant when local midnight does not exist', () => {
    // Сан-Паулу, 04.11.2018: годинник перевели з 00:00 на 01:00 — опівночі не було.
    expect(startOfLocalDay(parseLocalDate('2018-11-04'), 'America/Sao_Paulo').toString()).toBe(
      '2018-11-04T03:00:00Z',
    );
  });
});

describe('occurrenceOf', () => {
  it('pairs the UTC instant with the household local date', () => {
    const occ = occurrenceOf('2026-11-23T23:30:00Z');
    expect(occ.occurredAt.toString()).toBe('2026-11-23T23:30:00Z');
    expect(occ.localDate).toBe('2026-11-24');
  });
});
