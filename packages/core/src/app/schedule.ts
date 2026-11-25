import { type LocalDate, toPlainDate } from '../time/local-date.js';
import type { RecurringFrequency } from './model.js';

/**
 * k-та дата розкладу від `anchor` (k ≥ 0), як `private.recurring_date` у БД: місяці й роки
 * рахуються від anchor з обрізанням до кінця місяця (31.01 → 28.02 → 31.03).
 */
export function recurringDate(
  anchor: LocalDate,
  frequency: RecurringFrequency,
  intervalCount: number,
  k: number,
): LocalDate {
  const d = toPlainDate(anchor);
  const n = intervalCount * k;
  const next =
    frequency === 'weekly'
      ? d.add({ days: 7 * n })
      : frequency === 'monthly'
        ? d.add({ months: n }, { overflow: 'constrain' })
        : d.add({ years: n }, { overflow: 'constrain' });
  return next.toString() as LocalDate;
}

/** Номер першої дати розкладу, не ранішої за `from`. */
export function firstSeqOnOrAfter(
  anchor: LocalDate,
  frequency: RecurringFrequency,
  intervalCount: number,
  from: LocalDate,
): number {
  let k = 0;
  while (recurringDate(anchor, frequency, intervalCount, k) < from && k < 2000) k += 1;
  return k;
}

/** Дати розкладу в [from, to), починаючи з номера `fromSeq`. */
export function recurringDatesBetween(
  schedule: {
    anchorDate: LocalDate;
    frequency: RecurringFrequency;
    intervalCount: number;
  },
  fromSeq: number,
  from: LocalDate,
  to: LocalDate,
): LocalDate[] {
  const out: LocalDate[] = [];
  for (let k = fromSeq; k <= fromSeq + 60; k += 1) {
    const d = recurringDate(schedule.anchorDate, schedule.frequency, schedule.intervalCount, k);
    if (d >= to) break;
    if (d >= from) out.push(d);
  }
  return out;
}
