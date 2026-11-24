import type { CurrencyCode } from '../money/currency.js';
import { type Money, money, subtract } from '../money/money.js';
import type { Category, PeriodTotalRow, TransactionType } from './model.js';

export interface CategoryTotal {
  /** null — «без категорії». */
  readonly categoryId: string | null;
  readonly name: string | null;
  readonly icon: string | null;
  readonly total: Money;
  readonly count: number;
  /** Частка від усіх витрат/доходів періоду, 0..1 (для відображення, не для розрахунків). */
  readonly share: number;
  readonly children: readonly CategoryTotal[];
}

export interface PeriodSummary {
  readonly income: Money;
  readonly expense: Money;
  /** income − expense. */
  readonly net: Money;
  readonly expenseByCategory: readonly CategoryTotal[];
  readonly incomeByCategory: readonly CategoryTotal[];
  readonly transactionCount: number;
}

/**
 * Збирає зведення періоду з агрегатів БД (`period_summary`). Тут немає власної арифметики над
 * транзакціями — лише складання вже порахованих БД сум у дерево категорій (bigint, без float).
 */
export function summarizePeriod(
  rows: readonly PeriodTotalRow[],
  categories: readonly Category[],
  baseCurrency: CurrencyCode,
): PeriodSummary {
  const byId = new Map(categories.map((c) => [c.id, c]));

  function byCategory(type: TransactionType): { list: CategoryTotal[]; total: bigint } {
    const typed = rows.filter((r) => r.type === type);
    const total = typed.reduce((acc, r) => acc + r.totalMinor, 0n);
    // root id (або null) → { сума, кількість, діти }
    const roots = new Map<
      string | null,
      { sum: bigint; count: number; children: Map<string, { sum: bigint; count: number }> }
    >();
    for (const r of typed) {
      const cat = r.categoryId ? byId.get(r.categoryId) : undefined;
      const rootId = cat ? (cat.parentId ?? cat.id) : null;
      const entry = roots.get(rootId) ?? {
        sum: 0n,
        count: 0,
        children: new Map<string, { sum: bigint; count: number }>(),
      };
      entry.sum += r.totalMinor;
      entry.count += r.count;
      if (cat?.parentId) {
        const child = entry.children.get(cat.id) ?? { sum: 0n, count: 0 };
        child.sum += r.totalMinor;
        child.count += r.count;
        entry.children.set(cat.id, child);
      }
      roots.set(rootId, entry);
    }
    const share = (part: bigint) => (total === 0n ? 0 : Number((part * 10_000n) / total) / 10_000);
    const toTotal = (
      id: string | null,
      sum: bigint,
      count: number,
      children: CategoryTotal[],
    ): CategoryTotal => {
      const cat = id ? byId.get(id) : undefined;
      return {
        categoryId: id,
        name: cat?.name ?? null,
        icon: cat?.icon ?? null,
        total: money(sum, baseCurrency),
        count,
        share: share(sum),
        children,
      };
    };
    const desc = (a: CategoryTotal, b: CategoryTotal) =>
      a.total.amount === b.total.amount ? 0 : a.total.amount > b.total.amount ? -1 : 1;
    const list = [...roots.entries()]
      .map(([id, e]) =>
        toTotal(
          id,
          e.sum,
          e.count,
          [...e.children.entries()].map(([cid, c]) => toTotal(cid, c.sum, c.count, [])).sort(desc),
        ),
      )
      .sort(desc);
    return { list, total };
  }

  const expense = byCategory('expense');
  const income = byCategory('income');
  const incomeMoney = money(income.total, baseCurrency);
  const expenseMoney = money(expense.total, baseCurrency);
  return {
    income: incomeMoney,
    expense: expenseMoney,
    net: subtract(incomeMoney, expenseMoney),
    expenseByCategory: expense.list,
    incomeByCategory: income.list,
    transactionCount: rows.reduce((acc, r) => acc + r.count, 0),
  };
}
