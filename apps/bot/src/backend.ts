import type { AiCallRecord } from '@crab/ai';
import {
  type FinanceServices,
  type InstantInput,
  type LocalDate,
  NotFoundError,
  createFinanceServices,
  createMemoryRepository,
  instantToISO,
  now,
} from '@crab/core';
import { type DraftStore, createMemoryDraftStore } from './drafts.js';

/** Журнал викликів AI (public.llm_calls під RLS користувача). */
export interface LlmCallStore {
  /** Записати виклики; повертає їхні id (у тому ж порядку). */
  record(householdId: string, calls: readonly AiCallRecord[]): Promise<string[]>;
  /** Користувач зберіг (accepted) або скасував чернетку; corrected — змінював поля. */
  resolve(
    ids: readonly string[],
    outcome: { accepted: boolean; corrected: boolean },
  ): Promise<void>;
}

export type AlertLevel = 'warning' | 'exceeded';

/** Дедуплікація алертів бюджету (public.budget_alerts). */
export interface AlertStore {
  /** true — алерт новий (надіслати); false — цей рівень уже був цього бюджетного місяця. */
  claim(input: {
    budgetId: string;
    month: LocalDate;
    level: AlertLevel;
    localDate: LocalDate;
  }): Promise<boolean>;
}

/** Сесія від імені привʼязаного користувача: ті самі сервіси ядра, що й у web. */
export interface BotSession {
  readonly userId: string;
  readonly services: FinanceServices;
  readonly drafts: DraftStore;
  readonly llmCalls: LlmCallStore;
  readonly alerts: AlertStore;
}

/** Задача «перевірити бюджети household за день» (private.jobs, ставить тригер на транзакціях). */
export interface BudgetCheckJob {
  readonly id: string;
  readonly householdId: string;
  readonly localDate: LocalDate;
  readonly attempts: number;
  /** Часова зона household (тихі години); null — невідома. */
  readonly timeZone: string | null;
}

export interface BudgetRecipient {
  readonly userId: string;
  /** Приватний чат = telegram_user_id. */
  readonly chatId: number;
}

/**
 * Усе, що боту потрібно від бекенда. Реалізації: Supabase (прод) і памʼять (тести).
 * Методи без сесії — службові (service_role), решта — під RLS користувача.
 */
export interface BotBackend {
  /** true — апдейт новий; false — уже оброблений (повторна доставка вебхука). */
  claimUpdate(updateId: number): Promise<boolean>;
  /** Обробка впала — дозволити Telegram повторити. */
  releaseUpdate(updateId: number): Promise<void>;
  /** Одноразовий токен із web (TTL 10 хв) → привʼязка. NotFoundError, якщо токен недійсний. */
  consumeLinkToken(token: string, telegramUserId: number, username: string | null): Promise<void>;
  /** Користувач Crab за Telegram id або null, якщо не привʼязаний. */
  resolveUser(telegramUserId: number): Promise<string | null>;
  session(userId: string): Promise<BotSession>;
  /** Забрати готові задачі перевірки бюджетів. */
  claimBudgetJobs(limit: number): Promise<BudgetCheckJob[]>;
  /** error = null — успіх; інакше повтор пізніше. */
  finishJob(jobId: string, error: string | null): Promise<void>;
  /** Відкласти задачу до моменту `until` (ISO) без витрати спроби — тихі години. */
  deferJob(jobId: string, until: string): Promise<void>;
  /** Учасники household з Telegram і увімкненими алертами. */
  budgetRecipients(householdId: string): Promise<BudgetRecipient[]>;
}

/**
 * Бекенд у памʼяті для тестів: один користувач, сервіси поверх memory-репозиторію ядра.
 * Токени привʼязки видає `services.telegram.createLink` так само, як у web.
 * Черга задач імітує тригер transactions_budget_check.
 */
export function createMemoryBotBackend(
  options: {
    userId?: string;
    fxRates?: Record<string, string>;
    clock?: () => InstantInput;
    /** Часова зона в задачах черги (за замовчуванням Europe/Kyiv). */
    jobTimeZone?: string | null;
  } = {},
) {
  const userId = options.userId ?? 'user-1';
  const jobs: {
    id: string;
    householdId: string;
    localDate: LocalDate;
    status: 'pending' | 'running' | 'done';
    attempts: number;
    error: string | null;
    runAfter: string | null;
  }[] = [];
  const repo = createMemoryRepository({
    userId,
    ...(options.fxRates ? { fxRates: options.fxRates } : {}),
    onExpenseChange(householdId, localDate) {
      const dup = jobs.some(
        (j) => j.status === 'pending' && j.householdId === householdId && j.localDate === localDate,
      );
      if (!dup)
        jobs.push({
          id: `job-${String(jobs.length + 1)}`,
          householdId,
          localDate,
          status: 'pending',
          attempts: 0,
          error: null,
          runAfter: null,
        });
    },
  });
  const services = options.clock
    ? createFinanceServices(repo, options.clock)
    : createFinanceServices(repo);
  const drafts = createMemoryDraftStore();
  const claimed = new Set<number>();
  const links = new Map<number, string>();
  const llmCalls: (AiCallRecord & {
    id: string;
    householdId: string;
    accepted: boolean | null;
    corrected: boolean | null;
  })[] = [];
  const alertKeys = new Set<string>();
  const alerts: { budgetId: string; month: LocalDate; level: AlertLevel; localDate: LocalDate }[] =
    [];

  const session: BotSession = {
    userId,
    services,
    drafts,
    llmCalls: {
      record(householdId, calls) {
        const ids = calls.map((c) => {
          const id = String(llmCalls.length + 1);
          llmCalls.push({ ...c, id, householdId, accepted: null, corrected: null });
          repo.recordAiCost(householdId, c.costUsd);
          return id;
        });
        return Promise.resolve(ids);
      },
      resolve(ids, outcome) {
        for (const c of llmCalls) if (ids.includes(c.id)) Object.assign(c, outcome);
        return Promise.resolve();
      },
    },
    alerts: {
      claim(a) {
        const key = `${a.budgetId}|${a.month}|${a.level}`;
        if (alertKeys.has(key)) return Promise.resolve(false);
        alertKeys.add(key);
        alerts.push(a);
        return Promise.resolve(true);
      },
    },
  };

  const backend: BotBackend = {
    claimUpdate(updateId) {
      if (claimed.has(updateId)) return Promise.resolve(false);
      claimed.add(updateId);
      return Promise.resolve(true);
    },
    releaseUpdate(updateId) {
      claimed.delete(updateId);
      return Promise.resolve();
    },
    consumeLinkToken(token, telegramUserId, username) {
      try {
        repo.linkTelegram(token, username);
      } catch {
        return Promise.reject(new NotFoundError('Link token is invalid or expired'));
      }
      links.set(telegramUserId, userId);
      return Promise.resolve();
    },
    resolveUser: (telegramUserId) => Promise.resolve(links.get(telegramUserId) ?? null),
    session: () => Promise.resolve(session),
    claimBudgetJobs(limit) {
      const at = instantToISO((options.clock ?? now)());
      const ready = jobs
        .filter((j) => j.status === 'pending' && (j.runAfter === null || j.runAfter <= at))
        .slice(0, limit);
      for (const j of ready) {
        j.status = 'running';
        j.attempts += 1;
      }
      return Promise.resolve(
        ready.map((j) => ({
          id: j.id,
          householdId: j.householdId,
          localDate: j.localDate,
          attempts: j.attempts,
          timeZone: options.jobTimeZone === undefined ? 'Europe/Kyiv' : options.jobTimeZone,
        })),
      );
    },
    finishJob(jobId, error) {
      const j = jobs.find((x) => x.id === jobId);
      if (j) {
        j.status = error === null ? 'done' : 'pending';
        j.error = error;
      }
      return Promise.resolve();
    },
    deferJob(jobId, until) {
      const j = jobs.find((x) => x.id === jobId);
      if (j) {
        j.status = 'pending';
        j.attempts = Math.max(0, j.attempts - 1);
        j.runAfter = until;
      }
      return Promise.resolve();
    },
    async budgetRecipients(householdId) {
      const settings = await repo.memberSettings(householdId);
      if (!settings.budgetAlerts) return [];
      return [...links.entries()]
        .filter(([, u]) => u === userId)
        .map(([chatId]) => ({ userId, chatId }));
    },
  };
  return { backend, repo, services, drafts, links, jobs, llmCalls, alerts };
}
