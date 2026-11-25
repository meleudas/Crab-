import { type Money, money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import type { LocalDate } from '../time/local-date.js';
import type { HouseholdMonth } from '../time/period.js';
import { NotFoundError, ValidationError } from './errors.js';
import type { Budget, BudgetLimit, BudgetState, Category } from './model.js';
import type { FinanceRepository } from './ports.js';
import { type PeriodQuery, loadHousehold, parsePositiveAmount, resolvePeriod } from './shared.js';

export interface BudgetLine {
  readonly budget: Budget;
  /** null — загальний бюджет. */
  readonly category: Category | null;
  readonly limit: Money;
  /** З якого місяця діє ліміт (перший день місяця-мітки). */
  readonly limitMonth: LocalDate;
  /** Ліміт успадковано з попереднього місяця (для цього місяця власного немає). */
  readonly inherited: boolean;
  readonly spent: Money;
  /** Може бути відʼємним (перевитрата). */
  readonly remaining: Money;
  readonly usedPct: number;
  readonly status: BudgetState;
  /**
   * «Заплановано» (рішення фази 7, п. 6): регулярні витрати періоду, ще не записані й не
   * пропущені. Алерти рахуються від фактичних витрат; це — прогноз.
   */
  readonly committed: Money;
  /** spent + committed. */
  readonly projected: Money;
  readonly projectedStatus: BudgetState;
}

export interface BudgetOverview {
  readonly from: LocalDate;
  readonly to: LocalDate;
  readonly month: HouseholdMonth | null;
  readonly total: BudgetLine | null;
  /** Категорійні бюджети: спершу перевищені, далі за % використання. */
  readonly categories: readonly BudgetLine[];
}

export const DEFAULT_WARN_PCT = 80;

const STATUS_ORDER: Record<BudgetState, number> = { exceeded: 0, warning: 1, ok: 2 };

/**
 * Місячні бюджети на категорію і загальний (SPEC M6). Витрачене і статус рахує БД
 * (`budget_status`), сервіс валідує ліміти і збирає огляд для UI/бота.
 */
export function createBudgetService(repo: FinanceRepository, clock: () => InstantInput = now) {
  function checkWarnPct(value: number): number {
    if (!Number.isInteger(value) || value < 1 || value > 100) {
      throw new ValidationError('warnPct', 'invalid');
    }
    return value;
  }

  return {
    list: (householdId: string) => repo.listBudgets(householdId),

    async overview(query: PeriodQuery & { householdId: string }): Promise<BudgetOverview> {
      const household = await loadHousehold(repo, query.householdId);
      const period = resolvePeriod(household, query, clock());
      const [budgets, rows, categories, commitments] = await Promise.all([
        repo.listBudgets(household.id),
        repo.budgetStatus({ householdId: household.id, from: period.from, to: period.to }),
        repo.listCategories(household.id),
        repo.recurringCommitments({ householdId: household.id, from: period.from, to: period.to }),
      ]);
      const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
      const expenses = commitments.filter((c) => c.type === 'expense');
      const committedFor = (categoryId: string | null): bigint =>
        expenses
          .filter(
            (c) =>
              categoryId === null ||
              c.categoryId === categoryId ||
              (c.categoryId !== null && parentOf.get(c.categoryId) === categoryId),
          )
          .reduce((acc, c) => acc + (c.baseAmountMinor ?? 0n), 0n);
      const base = household.settings.baseCurrency;
      const monthStart = period.month ? monthStartOf(period.month.key) : null;
      const budgetById = new Map(budgets.map((b) => [b.id, b]));
      const catById = new Map(categories.map((c) => [c.id, c]));
      const lines = rows.flatMap((r): BudgetLine[] => {
        const budget = budgetById.get(r.budgetId);
        if (!budget) return [];
        const committed = committedFor(r.categoryId);
        const projected = r.spentMinor + committed;
        const projectedStatus: BudgetState =
          projected > r.limitMinor
            ? 'exceeded'
            : projected * 100n >= r.limitMinor * BigInt(r.warnPct)
              ? 'warning'
              : 'ok';
        return [
          {
            budget,
            category: r.categoryId ? (catById.get(r.categoryId) ?? null) : null,
            limit: money(r.limitMinor, base),
            limitMonth: r.limitMonth,
            inherited: monthStart !== null && r.limitMonth < monthStart,
            spent: money(r.spentMinor, base),
            remaining: money(r.remainingMinor, base),
            usedPct: r.usedPct,
            status: r.status,
            committed: money(committed, base),
            projected: money(projected, base),
            projectedStatus,
          },
        ];
      });
      return {
        ...period,
        total: lines.find((l) => l.budget.categoryId === null) ?? null,
        categories: lines
          .filter((l) => l.budget.categoryId !== null)
          .sort(
            (a, b) =>
              STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
              b.usedPct - a.usedPct ||
              (a.category?.name ?? '').localeCompare(b.category?.name ?? '', 'uk'),
          ),
      };
    },

    /**
     * Задати ліміт на бюджетний місяць (за замовчуванням — поточний). Створює бюджет категорії
     * (або загальний), якщо його ще немає. Наступні місяці без власного ліміту успадковують цей.
     */
    async set(input: {
      householdId: string;
      categoryId: string | null;
      amount: Money | string;
      warnPct?: number;
      monthKey?: string;
    }): Promise<Budget> {
      const household = await loadHousehold(repo, input.householdId);
      const amount = parsePositiveAmount(input.amount, household.settings.baseCurrency);
      if (input.categoryId !== null) {
        const cat = (await repo.listCategories(household.id)).find(
          (c) => c.id === input.categoryId,
        );
        if (!cat || cat.archived) throw new ValidationError('categoryId', 'not_found');
        if (cat.kind !== 'expense') throw new ValidationError('categoryId', 'kind_mismatch');
      }
      const period = resolvePeriod(
        household,
        input.monthKey ? { monthKey: input.monthKey } : {},
        clock(),
      );
      if (!period.month) throw new ValidationError('monthKey', 'invalid');
      const saved = await repo.setBudgetLimit({
        householdId: household.id,
        categoryId: input.categoryId,
        month: monthStartOf(period.month.key),
        amountMinor: amount.amount,
        warnPct: input.warnPct === undefined ? null : checkWarnPct(input.warnPct),
      });
      return {
        id: saved.budgetId,
        householdId: household.id,
        categoryId: input.categoryId,
        warnPct: saved.warnPct,
      };
    },

    /** Історія лімітів бюджету: від найновішого місяця. */
    async history(householdId: string, budgetId: string): Promise<BudgetLimit[]> {
      const household = await loadHousehold(repo, householdId);
      return (await repo.listBudgetLimits(household.id))
        .filter((l) => l.budgetId === budgetId)
        .sort((a, b) => (a.month < b.month ? 1 : -1))
        .map((l) => ({
          budgetId: l.budgetId,
          month: l.month,
          limit: money(l.amountMinor, household.settings.baseCurrency),
        }));
    },

    async remove(householdId: string, budgetId: string): Promise<void> {
      const budget = (await repo.listBudgets(householdId)).find((b) => b.id === budgetId);
      if (!budget) throw new NotFoundError('Budget not found');
      await repo.archiveBudget(budget.id);
    },
  };
}

/** Перший день місяця-мітки: '2026-11' → '2026-11-01'. */
export function monthStartOf(monthKey: string): LocalDate {
  return `${monthKey}-01` as LocalDate;
}

export type BudgetService = ReturnType<typeof createBudgetService>;
