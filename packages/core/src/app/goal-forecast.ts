import { type LocalDate, toPlainDate } from '../time/local-date.js';
import type { GoalRow } from './model.js';

export type GoalStatus =
  /** Накопичено повну суму. */
  | 'achieved'
  /** За поточного темпу встигаємо до дедлайну (або дедлайну немає). */
  | 'on_track'
  /** Прогноз пізніше за дедлайн. */
  | 'behind'
  /** Дедлайн минув, суму не зібрано. */
  | 'overdue'
  /** Заощаджень немає (≤ 0 або нема даних) — прогноз неможливий. */
  | 'no_savings';

export interface GoalForecast {
  readonly remainingMinor: bigint;
  /** Скільки відкладати щомісяця, щоб встигнути; null — без дедлайну / досягнуто. */
  readonly requiredMonthlyMinor: bigint | null;
  /** Повних і неповних місяців до дедлайну (мін. 1); null — без дедлайну. */
  readonly monthsLeft: number | null;
  /** Коли зберемо за поточного темпу; null — не прогнозується. */
  readonly forecastDate: LocalDate | null;
  readonly status: GoalStatus;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

/** Місяців від today до date (неповний рахується як цілий, мінімум 1). */
export function monthsUntil(today: LocalDate, date: LocalDate): number {
  const d = toPlainDate(today).until(toPlainDate(date), { largestUnit: 'months' });
  return Math.max(1, d.months + d.years * 12 + (d.days > 0 ? 1 : 0));
}

/** Порядок розподілу заощаджень: пріоритет, потім ближчий дедлайн, потім старші. */
export function goalOrder(a: GoalRow, b: GoalRow): number {
  return (
    a.priority - b.priority ||
    (a.deadline ?? '9999-12-31').localeCompare(b.deadline ?? '9999-12-31') ||
    a.createdAt.localeCompare(b.createdAt)
  );
}

/**
 * Прогноз цілей (рішення фази 7, п. 2): середні заощадження за останні 3 місяці. Заощадження
 * йдуть на цілі по черзі за пріоритетом: друга ціль починає «наповнюватися» після першої.
 */
export function forecastGoals(
  goals: readonly GoalRow[],
  monthlySavingsMinor: bigint | null,
  today: LocalDate,
): Map<string, GoalForecast> {
  const out = new Map<string, GoalForecast>();
  let cumulative = 0n;
  for (const g of [...goals].filter((x) => x.archivedAt === null).sort(goalOrder)) {
    const remaining = g.targetMinor > g.savedMinor ? g.targetMinor - g.savedMinor : 0n;
    if (remaining === 0n) {
      out.set(g.id, {
        remainingMinor: 0n,
        requiredMonthlyMinor: null,
        monthsLeft: g.deadline ? monthsUntil(today, g.deadline) : null,
        forecastDate: null,
        status: 'achieved',
      });
      continue;
    }
    cumulative += remaining;
    const overdue = g.deadline !== null && g.deadline < today;
    const monthsLeft = g.deadline && !overdue ? monthsUntil(today, g.deadline) : null;
    const required = monthsLeft ? ceilDiv(remaining, BigInt(monthsLeft)) : null;
    let forecastDate: LocalDate | null = null;
    if (monthlySavingsMinor !== null && monthlySavingsMinor > 0n) {
      const months = Number(ceilDiv(cumulative, monthlySavingsMinor));
      forecastDate =
        months > 1200
          ? null
          : (toPlainDate(today).add({ months }, { overflow: 'constrain' }).toString() as LocalDate);
    }
    const status: GoalStatus = overdue
      ? 'overdue'
      : forecastDate === null
        ? 'no_savings'
        : g.deadline !== null && forecastDate > g.deadline
          ? 'behind'
          : 'on_track';
    out.set(g.id, {
      remainingMinor: remaining,
      requiredMonthlyMinor: required,
      monthsLeft,
      forecastDate,
      status,
    });
  }
  return out;
}
