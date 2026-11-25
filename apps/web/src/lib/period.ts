import {
  type HouseholdMonth,
  type LocalDate,
  addDays,
  householdMonthByKey,
  householdMonthOf,
  previousHouseholdMonth,
} from '@crab/core';

/**
 * Період у фільтрах: розрахунковий місяць (з урахуванням дня початку місяця) або довільний
 * діапазон дат. У URL: `m=YYYY-MM` або `from=YYYY-MM-DD&to=YYYY-MM-DD` (`to` — включно).
 */
export type Period =
  { kind: 'month'; month: HouseholdMonth } | { kind: 'range'; from: LocalDate; to: LocalDate };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isLocalDate(value: string | null): value is LocalDate {
  if (!value || !DATE.test(value)) return false;
  const d = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function parsePeriod(params: URLSearchParams, currentKey: string, startDay: number): Period {
  const from = params.get('from');
  const to = params.get('to');
  if (isLocalDate(from) && isLocalDate(to) && from <= to) return { kind: 'range', from, to };
  try {
    return { kind: 'month', month: householdMonthByKey(params.get('m') ?? currentKey, startDay) };
  } catch {
    return { kind: 'month', month: householdMonthByKey(currentKey, startDay) };
  }
}

/** Межі для запитів: [from, toExclusive). */
export function periodBounds(period: Period): { from: LocalDate; to: LocalDate } {
  return period.kind === 'month'
    ? { from: period.month.start, to: period.month.end }
    : { from: period.from, to: addDays(period.to, 1) };
}

/** Записує період у параметри (місяць прибирає from/to і навпаки). */
export function writePeriod(params: URLSearchParams, period: Period, currentKey: string): void {
  params.delete('m');
  params.delete('from');
  params.delete('to');
  if (period.kind === 'month') {
    if (period.month.key !== currentKey) params.set('m', period.month.key);
  } else {
    params.set('from', period.from);
    params.set('to', period.to);
  }
}

export type PresetId = 'thisMonth' | 'lastMonth' | 'last3' | 'thisYear' | 'lastYear';

export function presetPeriod(id: PresetId, today: LocalDate, startDay: number): Period {
  const current = householdMonthOf(today, startDay);
  switch (id) {
    case 'thisMonth':
      return { kind: 'month', month: current };
    case 'lastMonth':
      return { kind: 'month', month: previousHouseholdMonth(current, startDay) };
    case 'last3': {
      const first = previousHouseholdMonth(previousHouseholdMonth(current, startDay), startDay);
      return { kind: 'range', from: first.start, to: addDays(current.end, -1) };
    }
    case 'thisYear': {
      const y = today.slice(0, 4);
      return { kind: 'range', from: `${y}-01-01` as LocalDate, to: `${y}-12-31` as LocalDate };
    }
    case 'lastYear': {
      const y = String(Number(today.slice(0, 4)) - 1);
      return { kind: 'range', from: `${y}-01-01` as LocalDate, to: `${y}-12-31` as LocalDate };
    }
  }
}

export function samePeriod(a: Period, b: Period): boolean {
  const x = periodBounds(a);
  const y = periodBounds(b);
  return x.from === y.from && x.to === y.to;
}

export function toDate(d: LocalDate): Date {
  const [y = 1970, m = 1, day = 1] = d.split('-').map(Number);
  return new Date(y, m - 1, day, 12);
}

export function fromDate(d: Date): LocalDate {
  const y = String(d.getFullYear()).padStart(4, '0');
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}` as LocalDate;
}
