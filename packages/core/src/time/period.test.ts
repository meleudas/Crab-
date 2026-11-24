import { describe, expect, it } from 'vitest';
import {
  InvalidMonthStartDayError,
  householdMonthByKey,
  householdMonthOf,
  householdMonthRange,
  isInHouseholdMonth,
  localDateOf,
  nextHouseholdMonth,
  parseLocalDate,
  previousHouseholdMonth,
} from '../index.js';

const d = parseLocalDate;

describe('householdMonthOf, calendar months (start day 1)', () => {
  it('returns [1st, 1st of next month)', () => {
    expect(householdMonthOf(d('2026-11-24'))).toEqual({
      key: '2026-11',
      start: '2026-11-01',
      end: '2026-12-01',
    });
    expect(householdMonthOf(d('2026-12-31'))).toEqual({
      key: '2026-12',
      start: '2026-12-01',
      end: '2027-01-01',
    });
    expect(householdMonthOf(d('2028-02-29')).end).toBe('2028-03-01');
  });

  it('first and last day belong to their own month', () => {
    expect(householdMonthOf(d('2026-11-01')).key).toBe('2026-11');
    expect(householdMonthOf(d('2026-11-30')).key).toBe('2026-11');
  });
});

describe('householdMonthOf, custom start day', () => {
  it('salary on the 25th: period runs 25th → 24th and is labelled by the month it ends in', () => {
    expect(householdMonthOf(d('2026-11-24'), 25)).toEqual({
      key: '2026-11',
      start: '2026-10-25',
      end: '2026-11-25',
    });
    expect(householdMonthOf(d('2026-11-25'), 25)).toEqual({
      key: '2026-12',
      start: '2026-11-25',
      end: '2026-12-25',
    });
  });

  it('wraps the year', () => {
    expect(householdMonthOf(d('2026-01-10'), 25)).toEqual({
      key: '2026-01',
      start: '2025-12-25',
      end: '2026-01-25',
    });
  });

  it('works through February with start day 28', () => {
    expect(householdMonthOf(d('2026-02-28'), 28)).toEqual({
      key: '2026-03',
      start: '2026-02-28',
      end: '2026-03-28',
    });
    expect(householdMonthOf(d('2026-03-01'), 28).key).toBe('2026-03');
    expect(householdMonthOf(d('2026-02-27'), 28).key).toBe('2026-02');
  });

  it('rejects start days outside 1..28', () => {
    for (const day of [0, 29, 31, -1, 1.5]) {
      expect(() => householdMonthOf(d('2026-11-24'), day)).toThrow(InvalidMonthStartDayError);
    }
  });

  it('consecutive periods tile the calendar with no gaps or overlaps', () => {
    for (const startDay of [1, 5, 15, 25, 28]) {
      let period = householdMonthOf(d('2025-12-15'), startDay);
      for (let i = 0; i < 24; i++) {
        const next = nextHouseholdMonth(period, startDay);
        expect(next.start).toBe(period.end);
        expect(previousHouseholdMonth(next, startDay)).toEqual(period);
        expect(householdMonthByKey(next.key, startDay)).toEqual(next);
        expect(next.key).not.toBe(period.key);
        period = next;
      }
    }
  });
});

describe('householdMonthByKey and membership', () => {
  it('builds a period by key', () => {
    expect(householdMonthByKey('2026-11')).toEqual(householdMonthOf(d('2026-11-15')));
    expect(householdMonthByKey('2026-11', 25)).toEqual({
      key: '2026-11',
      start: '2026-10-25',
      end: '2026-11-25',
    });
    expect(householdMonthByKey('2026-01', 25).start).toBe('2025-12-25');
    expect(householdMonthByKey('2026-03', 28).start).toBe('2026-02-28');
    expect(() => householdMonthByKey('2026-13')).toThrow();
    expect(() => householdMonthByKey('nov')).toThrow();
  });

  it('isInHouseholdMonth is half-open', () => {
    const nov = householdMonthByKey('2026-11');
    expect(isInHouseholdMonth(d('2026-11-01'), nov)).toBe(true);
    expect(isInHouseholdMonth(d('2026-11-30'), nov)).toBe(true);
    expect(isInHouseholdMonth(d('2026-12-01'), nov)).toBe(false);
    expect(isInHouseholdMonth(d('2026-10-31'), nov)).toBe(false);
  });
});

describe('householdMonthRange (instants for SQL)', () => {
  it('November 2026 in Kyiv (winter time all month)', () => {
    const { from, to } = householdMonthRange(householdMonthByKey('2026-11'));
    expect(from.toString()).toBe('2026-10-31T22:00:00Z');
    expect(to.toString()).toBe('2026-11-30T22:00:00Z');
  });

  it('October 2026 starts in summer time and ends in winter time', () => {
    const { from, to } = householdMonthRange(householdMonthByKey('2026-10'));
    expect(from.toString()).toBe('2026-09-30T21:00:00Z');
    expect(to.toString()).toBe('2026-10-31T22:00:00Z');
  });

  it('a purchase at 00:30 Kyiv on Nov 1 belongs to November, although it is still October in UTC', () => {
    const at = '2026-10-31T22:30:00Z';
    const nov = householdMonthByKey('2026-11');
    expect(isInHouseholdMonth(localDateOf(at), nov)).toBe(true);
    const { from, to } = householdMonthRange(nov);
    const ms = Date.parse(at);
    expect(ms >= from.epochMilliseconds && ms < to.epochMilliseconds).toBe(true);
  });

  it('works for other zones', () => {
    const { from } = householdMonthRange(householdMonthByKey('2026-11'), 'America/New_York');
    expect(from.toString()).toBe('2026-11-01T04:00:00Z'); // EDT до 01.11 02:00
  });
});
