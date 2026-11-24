import { type Money, money } from '../money/money.js';
import { type LocalDate, toPlainDate } from '../time/local-date.js';
import type { RecurringFrequency, RecurringPayment, Transaction } from './model.js';

/** Зміна ціни підписки: та сама назва продавця, регулярні інтервали, нова сума. */
export interface PriceChange {
  /** Нормалізована назва (ключ групи). */
  readonly key: string;
  /** Як записано в останній транзакції. */
  readonly merchant: string;
  readonly period: RecurringFrequency;
  readonly previous: Money;
  readonly current: Money;
  readonly changedOn: LocalDate;
  /** Транзакція з новою ціною. */
  readonly transactionId: string;
  /** Регулярний платіж із тим самим merchant (щоб оновити суму), або null. */
  readonly paymentId: string | null;
}

/** «Netflix.com», « NETFLIX » → «netflix com» / «netflix». */
export function merchantKey(merchant: string): string {
  return merchant
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const CADENCE: readonly { period: RecurringFrequency; min: number; max: number }[] = [
  { period: 'weekly', min: 6, max: 8 },
  { period: 'monthly', min: 25, max: 35 },
  { period: 'yearly', min: 350, max: 380 },
];

function gapDays(a: LocalDate, b: LocalDate): number {
  return toPlainDate(a).until(toPlainDate(b), { largestUnit: 'days' }).days;
}

function cadenceOf(gap: number): RecurringFrequency | null {
  return CADENCE.find((c) => gap >= c.min && gap <= c.max)?.period ?? null;
}

/**
 * Рішення фази 7, п. 4: зміна ціни підписки визначається автоматично з транзакцій. Серія —
 * витрати з тим самим (нормалізованим) merchant і валютою. Остання витрата — «нова ціна», якщо:
 *  • три останні йдуть з однаковим інтервалом (тиждень ±1, місяць 25–35 днів), дві перші — з
 *    однаковою сумою, а остання — з іншою;
 *  • для річних достатньо двох (інтервал 350–380 днів).
 * Інші покупки в того ж продавця між ними ламають інтервал — супермаркет не стане «підпискою».
 */
export function detectPriceChanges(
  transactions: readonly Transaction[],
  payments: readonly RecurringPayment[] = [],
): PriceChange[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of transactions) {
    if (t.type !== 'expense' || t.deletedAt !== null || !t.merchant) continue;
    const key = merchantKey(t.merchant);
    if (key === '') continue;
    const gkey = `${key}|${t.amount.currency}`;
    const list = groups.get(gkey) ?? [];
    list.push(t);
    groups.set(gkey, list);
  }
  const out: PriceChange[] = [];
  for (const [gkey, list] of groups) {
    const series = [...list].sort((a, b) =>
      a.localDate === b.localDate
        ? a.occurredAt.localeCompare(b.occurredAt)
        : a.localDate.localeCompare(b.localDate),
    );
    const last = series.at(-1);
    const prev = series.at(-2);
    if (!last || !prev || last.amount.amount === prev.amount.amount) continue;
    const period = cadenceOf(gapDays(prev.localDate, last.localDate));
    if (!period) continue;
    if (period !== 'yearly') {
      const prev2 = series.at(-3);
      if (prev2?.amount.amount !== prev.amount.amount) continue;
      if (cadenceOf(gapDays(prev2.localDate, prev.localDate)) !== period) continue;
    }
    const key = gkey.slice(0, gkey.lastIndexOf('|'));
    const payment = payments.find(
      (p) => p.active && p.merchant !== null && merchantKey(p.merchant) === key,
    );
    out.push({
      key,
      merchant: last.merchant ?? key,
      period,
      previous: money(prev.amount.amount, prev.amount.currency),
      current: money(last.amount.amount, last.amount.currency),
      changedOn: last.localDate,
      transactionId: last.id,
      paymentId: payment?.id ?? null,
    });
  }
  return out.sort((a, b) => b.changedOn.localeCompare(a.changedOn));
}
