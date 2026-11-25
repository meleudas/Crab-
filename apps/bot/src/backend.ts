import { type AiCallRecord, type AiParseCacheStore, createMemoryAiParseCache } from '@crab/ai';
import {
  type FinanceServices,
  type InstantInput,
  type LocalDate,
  type Money,
  NotFoundError,
  type Transaction,
  type TransactionType,
  addDays,
  createFinanceServices,
  createMemoryRepository,
  instantToISO,
  now,
  scrubText,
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
  /** Фаза 7: true — про зміну ціни (транзакцію з новою ціною) ще не повідомляли. */
  claimPrice(transactionId: string): Promise<boolean>;
}

/** Сесія від імені привʼязаного користувача: ті самі сервіси ядра, що й у web. */
export interface BotSession {
  readonly userId: string;
  readonly services: FinanceServices;
  readonly drafts: DraftStore;
  readonly llmCalls: LlmCallStore;
  readonly alerts: AlertStore;
  /** Кеш однакових AI-розборів (БД у проді, памʼять у тестах). */
  readonly parseCache: AiParseCacheStore;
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

/** Задачі фази 7 у private.jobs. */
export type PlanningJobKind =
  | 'recurring_due'
  | 'price_check'
  | 'weekly_digest'
  | 'monthly_digest'
  /** Фаза 10: витрати на AI перетнули поріг денного ліміту → власнику. */
  | 'ai_cost_alert';

/** Фаза 10: факти для глибокої перевірки здоровʼя (public.ops_health). */
export interface OpsHealth {
  readonly db: 'ok';
  readonly at: string;
  readonly jobs: {
    readonly pending: number;
    readonly overdue: number;
    readonly stale_running: number;
    readonly failed_24h: number;
    readonly oldest_overdue_sec: number;
  };
  readonly last_backup: {
    readonly at: string;
    readonly age_hours: number;
    readonly bytes: number | null;
  } | null;
  readonly cron: readonly { readonly name: string; readonly active: boolean }[] | null;
}

export interface QueueJob {
  readonly id: string;
  readonly kind: PlanningJobKind;
  readonly householdId: string;
  /** recurring_due: occurrence_id; price_check: local_date; weekly_digest: week_start; monthly_digest: month_key. */
  readonly payload: Readonly<Record<string, unknown>>;
  readonly attempts: number;
  readonly timeZone: string | null;
}

/** Нагадування про регулярний платіж (кому і що). */
export interface RecurringReminder {
  readonly occurrenceId: string;
  readonly paymentId: string;
  readonly householdId: string;
  readonly userId: string;
  readonly chatId: number;
  readonly name: string;
  readonly type: TransactionType;
  readonly amount: Money;
  readonly dueDate: LocalDate;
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
  /** Фаза 7: забрати готові задачі нагадувань / цін / дайджесту. */
  claimJobs(kind: PlanningJobKind, limit: number): Promise<QueueJob[]>;
  /** Те, що робить pg_cron щогодини: випадки платежів і дайджести (для середовищ без cron). */
  runSchedules(): Promise<void>;
  /** Кому нагадати про випадок (автор платежу з Telegram) або null — вже не треба. */
  recurringReminder(occurrenceId: string): Promise<RecurringReminder | null>;
  /** Учасники з Telegram і увімкненим дайджестом. */
  digestRecipients(householdId: string): Promise<BudgetRecipient[]>;
  /** Фаза 10: власник household з активним Telegram (алерти витрат на AI). */
  ownerRecipients(householdId: string): Promise<BudgetRecipient[]>;
  /** Фаза 10: стан черги, бекапу й cron (service_role). */
  health(): Promise<OpsHealth>;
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
  const queue: {
    id: string;
    kind: PlanningJobKind;
    householdId: string;
    payload: Record<string, unknown>;
    status: 'pending' | 'running' | 'done';
    attempts: number;
    error: string | null;
    runAfter: string | null;
    dedupe: string;
  }[] = [];
  const enqueue = (
    kind: PlanningJobKind,
    householdId: string,
    payload: Record<string, unknown>,
    dedupe: string,
  ) => {
    if (
      queue.some((j) => j.dedupe === dedupe && (j.status === 'pending' || kind === 'weekly_digest'))
    )
      return;
    queue.push({
      id: `q-${String(queue.length + 1)}`,
      kind,
      householdId,
      payload,
      status: 'pending',
      attempts: 0,
      error: null,
      runAfter: null,
      dedupe,
    });
  };
  const repo = createMemoryRepository({
    userId,
    ...(options.fxRates ? { fxRates: options.fxRates } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    onTransactionCreated(t: Transaction) {
      if (t.type === 'expense' && t.merchant)
        enqueue(
          'price_check',
          t.householdId,
          { local_date: t.localDate },
          `price_check:${t.householdId}:${t.localDate}`,
        );
    },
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
  /** Як private.tg_llm_calls_cost_alert: найвищий новий поріг → задача, нижчі лише позначаються. */
  const costKeys = new Set<string>();
  const costAlert = (
    householdId: string,
    before: number,
    after: number,
    limit: number,
    localDate: LocalDate,
  ) => {
    if (limit <= 0 || after <= before) return;
    let sent = false;
    for (const t of [100, 80, 50]) {
      if (after < (limit * t) / 100) continue;
      const key = `${householdId}|${localDate}|${String(t)}`;
      if (!costKeys.has(key) && !sent)
        enqueue(
          'ai_cost_alert',
          householdId,
          {
            local_date: localDate,
            threshold: t,
            spent_usd: Math.round(after * 10000) / 10000,
            limit_usd: limit,
          },
          `ai_cost_alert:${key}`,
        );
      costKeys.add(key);
      sent = true;
    }
  };
  let opsHealth: OpsHealth = {
    db: 'ok',
    at: instantToISO((options.clock ?? now)()),
    jobs: { pending: 0, overdue: 0, stale_running: 0, failed_24h: 0, oldest_overdue_sec: 0 },
    last_backup: null,
    cron: null,
  };
  const priceKeys = new Set<string>();
  const alerts: { budgetId: string; month: LocalDate; level: AlertLevel; localDate: LocalDate }[] =
    [];

  const parseCache = createMemoryAiParseCache();
  const session: BotSession = {
    userId,
    services,
    drafts,
    parseCache,
    llmCalls: {
      async record(householdId, calls) {
        const ids: string[] = [];
        for (const c of calls) {
          const id = String(llmCalls.length + 1);
          llmCalls.push({
            ...c,
            id,
            householdId,
            accepted: null,
            corrected: null,
            error: scrubText(c.error ?? '') || null,
          });
          const before = await repo.aiUsageToday(householdId);
          repo.recordAiCost(householdId, c.costUsd);
          costAlert(
            householdId,
            before.spentUsd,
            before.spentUsd + c.costUsd,
            before.limitUsd,
            before.localDate,
          );
          ids.push(id);
        }
        return ids;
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
      claimPrice(transactionId) {
        if (priceKeys.has(transactionId)) return Promise.resolve(false);
        priceKeys.add(transactionId);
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
      const j = jobs.find((x) => x.id === jobId) ?? queue.find((x) => x.id === jobId);
      if (j) {
        j.status = error === null ? 'done' : 'pending';
        j.error = error;
      }
      return Promise.resolve();
    },
    deferJob(jobId, until) {
      const j = jobs.find((x) => x.id === jobId) ?? queue.find((x) => x.id === jobId);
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
    claimJobs(kind, limit) {
      const at = instantToISO((options.clock ?? now)());
      const ready = queue
        .filter(
          (j) =>
            j.kind === kind && j.status === 'pending' && (j.runAfter === null || j.runAfter <= at),
        )
        .slice(0, limit);
      for (const j of ready) {
        j.status = 'running';
        j.attempts += 1;
      }
      return Promise.resolve(
        ready.map((j) => ({
          id: j.id,
          kind: j.kind,
          householdId: j.householdId,
          payload: { ...j.payload },
          attempts: j.attempts,
          timeZone: options.jobTimeZone === undefined ? 'Europe/Kyiv' : options.jobTimeZone,
        })),
      );
    },
    runSchedules() {
      for (const o of repo.scheduleRecurring())
        enqueue(
          'recurring_due',
          o.householdId,
          { occurrence_id: o.id, local_date: o.dueDate },
          `recurring_due:${o.id}`,
        );
      return Promise.resolve();
    },
    async recurringReminder(occurrenceId) {
      const o = repo.planning.occurrences.find((x) => x.id === occurrenceId);
      if (o?.status !== 'pending') return null;
      const p = repo.planning.payments.find((x) => x.id === o.paymentId);
      if (!p?.active || !p.remind) return null;
      const settings = await repo.memberSettings(p.householdId);
      const chatId = [...links.entries()].find(([, u]) => u === p.userId)?.[0];
      if (!settings.recurringReminders || chatId === undefined) return null;
      return {
        occurrenceId: o.id,
        paymentId: p.id,
        householdId: p.householdId,
        userId: p.userId,
        chatId,
        name: p.name,
        type: p.type,
        amount: o.amount,
        dueDate: o.dueDate,
      };
    },
    async digestRecipients(householdId) {
      const settings = await repo.memberSettings(householdId);
      if (!settings.weeklyDigest) return [];
      return [...links.entries()]
        .filter(([, u]) => u === userId)
        .map(([chatId]) => ({ userId, chatId }));
    },
    // у памʼяті один користувач — він і створив household (owner)
    ownerRecipients: () =>
      Promise.resolve(
        [...links.entries()]
          .filter(([, u]) => u === userId)
          .map(([chatId]) => ({ userId, chatId })),
      ),
    health: () => Promise.resolve(opsHealth),
  };
  /** Тестовий хелпер: як private.enqueue_weekly_digests у неділю ввечері. */
  const enqueueDigest = (householdId: string, weekStart: LocalDate) => {
    enqueue(
      'weekly_digest',
      householdId,
      { week_start: weekStart, local_date: addDays(weekStart, 6) },
      `weekly_digest:${householdId}:${weekStart}`,
    );
  };
  const enqueueMonthlyDigest = (householdId: string, monthKey: string) => {
    enqueue(
      'monthly_digest',
      householdId,
      { month_key: monthKey },
      `monthly_digest:${householdId}:${monthKey}`,
    );
  };
  return {
    backend,
    repo,
    services,
    drafts,
    links,
    jobs,
    queue,
    enqueueDigest,
    enqueueMonthlyDigest,
    llmCalls,
    alerts,
    /** Тестовий хелпер: що поверне ops_health. */
    setHealth: (h: OpsHealth) => {
      opsHealth = h;
    },
  };
}
