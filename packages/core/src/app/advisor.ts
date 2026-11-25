import { formatMoney } from '../money/format.js';
import { money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import { type LocalDate, localDateOf, parseLocalDate } from '../time/local-date.js';
import { householdMonthByKey, householdMonthOf } from '../time/period.js';
import { createBudgetService } from './budgets.js';
import { ConflictError, NotFoundError, ValidationError } from './errors.js';
import { createGoalService } from './goals.js';
import type { FinanceRepository } from './ports.js';
import { cleanText, loadHousehold, parsePositiveAmount } from './shared.js';

/**
 * AI-порадник (фаза 9): історія діалогу і дії, які модель лише ПРОПОНУЄ (ліміт бюджету, ціль).
 * Виконує дію тільки явне підтвердження користувача (`confirm`) — тими самими сервісами, що й
 * web-форми, під RLS цього користувача.
 */

export type AdvisorRole = 'user' | 'assistant';
export type AdvisorChannel = 'web' | 'telegram';

export interface AdvisorMessage {
  readonly id: string;
  readonly householdId: string;
  readonly role: AdvisorRole;
  readonly content: string;
  /** Період і фільтри, з яких узято числа відповіді (рішення фази 9, п. 7). */
  readonly scope: string | null;
  readonly channel: AdvisorChannel;
  readonly createdAt: string;
}

export interface BudgetActionPayload {
  readonly kind: 'budget';
  /** null — загальний ліміт місяця. */
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  /** Сума в мінімальних одиницях базової валюти (рядок bigint). */
  readonly amountMinor: string;
  readonly currency: string;
  readonly monthKey: string;
}

export interface GoalActionPayload {
  readonly kind: 'goal';
  readonly name: string;
  readonly targetMinor: string;
  readonly currency: string;
  readonly deadline: LocalDate | null;
  readonly priority: number;
  readonly isShared: boolean;
}

export type AdvisorActionPayload = BudgetActionPayload | GoalActionPayload;
export type AdvisorActionStatus = 'pending' | 'confirmed' | 'cancelled';

export interface AdvisorAction {
  readonly id: string;
  readonly householdId: string;
  readonly kind: AdvisorActionPayload['kind'];
  readonly payload: AdvisorActionPayload;
  /** Людський опис для картки підтвердження. */
  readonly summary: string;
  readonly status: AdvisorActionStatus;
  /** id створеного бюджету / цілі після підтвердження. */
  readonly resultId: string | null;
  readonly createdAt: string;
}

export interface NewAdvisorMessage {
  householdId: string;
  role: AdvisorRole;
  content: string;
  scope: string | null;
  channel: AdvisorChannel;
}

export interface NewAdvisorAction {
  householdId: string;
  payload: AdvisorActionPayload;
  summary: string;
}

/** Скільки останніх повідомлень іде в контекст моделі (SPEC M10: «останні N»). */
export const ADVISOR_HISTORY = 10;

export function advisorMonthName(monthKey: string): string {
  const [y = '1970', m = '1'] = monthKey.split('-');
  const text = new Intl.DateTimeFormat('uk-UA', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(Number(y), Number(m) - 1, 15)));
  return text.replace(/\s*р\.$/, '');
}

export function createAdvisorService(repo: FinanceRepository, clock: () => InstantInput = now) {
  const budgets = createBudgetService(repo, clock);
  const goals = createGoalService(repo, clock);

  async function pendingAction(householdId: string, actionId: string): Promise<AdvisorAction> {
    const action = await repo.getAdvisorAction(householdId, actionId);
    if (!action) throw new NotFoundError('Advisor action not found');
    if (action.status !== 'pending') throw new ConflictError(`Action is ${action.status}`);
    return action;
  }

  return {
    /** Останні повідомлення користувача з порадником (хронологічно). */
    history: (householdId: string, limit = 30) => repo.listAdvisorMessages(householdId, limit),

    record: (input: NewAdvisorMessage) => repo.addAdvisorMessage(input),

    clearHistory: (householdId: string) => repo.clearAdvisorMessages(householdId),

    /** Дії, що чекають на підтвердження. */
    pending: (householdId: string) => repo.listAdvisorActions(householdId, 'pending'),

    get: (householdId: string, actionId: string) => repo.getAdvisorAction(householdId, actionId),

    /**
     * Пропозиція ліміту бюджету: категорія за назвою або id (null — загальний), сума в базовій
     * валюті, бюджетний місяць (за замовчуванням поточний). Нічого не змінює — лише картка.
     */
    async proposeBudget(input: {
      householdId: string;
      category: string | null;
      amount: string;
      monthKey?: string;
    }): Promise<AdvisorAction> {
      const household = await loadHousehold(repo, input.householdId);
      const base = household.settings.baseCurrency;
      const amount = parsePositiveAmount(input.amount, base);
      let categoryId: string | null = null;
      let categoryName: string | null = null;
      if (input.category !== null && input.category.trim() !== '') {
        const wanted = input.category.trim().toLocaleLowerCase('uk');
        const cat = (await repo.listCategories(household.id)).find(
          (c) =>
            !c.archived &&
            c.kind === 'expense' &&
            (c.id === input.category || c.name.toLocaleLowerCase('uk') === wanted),
        );
        if (!cat) throw new ValidationError('category', 'not_found');
        categoryId = cat.id;
        categoryName = cat.name;
      }
      const startDay = household.settings.monthStartDay;
      let monthKey: string;
      try {
        monthKey = input.monthKey
          ? householdMonthByKey(input.monthKey, startDay).key
          : householdMonthOf(localDateOf(clock(), household.settings.timeZone), startDay).key;
      } catch {
        throw new ValidationError('monthKey', 'invalid');
      }
      const what = categoryName ? `«${categoryName}»` : 'загальний';
      return repo.createAdvisorAction({
        householdId: household.id,
        payload: {
          kind: 'budget',
          categoryId,
          categoryName,
          amountMinor: amount.amount.toString(),
          currency: base,
          monthKey,
        },
        summary: `Ліміт бюджету ${what} на ${advisorMonthName(monthKey)}: ${formatMoney(amount, { locale: 'uk', fraction: 'auto' })}`,
      });
    },

    /** Пропозиція цілі накопичення (сума в базовій валюті). */
    async proposeGoal(input: {
      householdId: string;
      name: string;
      target: string;
      deadline?: string | null;
      priority?: number;
      isShared?: boolean;
    }): Promise<AdvisorAction> {
      const household = await loadHousehold(repo, input.householdId);
      const base = household.settings.baseCurrency;
      const name = cleanText(input.name, 'name', 80);
      if (!name) throw new ValidationError('name', 'required');
      const target = parsePositiveAmount(input.target, base, 'target');
      let deadline: LocalDate | null = null;
      if (input.deadline) {
        try {
          deadline = parseLocalDate(input.deadline);
        } catch {
          throw new ValidationError('deadline', 'invalid');
        }
      }
      const priority = Math.min(5, Math.max(1, Math.round(input.priority ?? 3)));
      const isShared = input.isShared ?? true;
      const parts = [
        `Ціль «${name}»: ${formatMoney(target, { locale: 'uk', fraction: 'auto' })}`,
        deadline ? `до ${deadline.split('-').reverse().join('.')}` : null,
        `пріоритет ${String(priority)}`,
        isShared ? 'спільна' : 'особиста',
      ].filter((p): p is string => p !== null);
      return repo.createAdvisorAction({
        householdId: household.id,
        payload: {
          kind: 'goal',
          name,
          targetMinor: target.amount.toString(),
          currency: base,
          deadline,
          priority,
          isShared,
        },
        summary: parts.join(', '),
      });
    },

    /**
     * Підтвердження: спершу атомарно «забираємо» дію (pending → confirmed), потім виконуємо від
     * імені користувача (під його RLS). Помилка виконання повертає дію в pending. Повторно —
     * ConflictError.
     */
    async confirm(householdId: string, actionId: string): Promise<AdvisorAction> {
      const action = await pendingAction(householdId, actionId);
      const claimed = await repo.transitionAdvisorAction(
        householdId,
        actionId,
        'pending',
        'confirmed',
        null,
      );
      if (!claimed) throw new ConflictError('Action is already resolved');
      const p = action.payload;
      let resultId: string;
      try {
        const base = (await loadHousehold(repo, householdId)).settings.baseCurrency;
        if (p.kind === 'budget') {
          const budget = await budgets.set({
            householdId,
            categoryId: p.categoryId,
            amount: money(BigInt(p.amountMinor), base),
            monthKey: p.monthKey,
          });
          resultId = budget.id;
        } else {
          const goal = await goals.create({
            householdId,
            name: p.name,
            target: money(BigInt(p.targetMinor), base),
            deadline: p.deadline,
            priority: p.priority,
            isShared: p.isShared,
          });
          resultId = goal.id;
        }
      } catch (error) {
        await repo.transitionAdvisorAction(householdId, actionId, 'confirmed', 'pending', null);
        throw error;
      }
      const done = await repo.transitionAdvisorAction(
        householdId,
        actionId,
        'confirmed',
        'confirmed',
        resultId,
      );
      return done ?? { ...claimed, resultId };
    },

    async cancel(householdId: string, actionId: string): Promise<AdvisorAction> {
      await pendingAction(householdId, actionId);
      const done = await repo.transitionAdvisorAction(
        householdId,
        actionId,
        'pending',
        'cancelled',
        null,
      );
      if (!done) throw new ConflictError('Action is already resolved');
      return done;
    },
  };
}

export type AdvisorService = ReturnType<typeof createAdvisorService>;
