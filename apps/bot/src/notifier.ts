import type { AiProvider } from '@crab/ai';
import {
  type BudgetLine,
  type InstantInput,
  householdMonthOf,
  instantToISO,
  monthStartOf,
  now,
  today as todayIn,
} from '@crab/core';
import type { AlertStore, BotBackend, BotSession } from './backend.js';
import { createPlanningJobs } from './planning-notifier.js';
import type { TelegramApi } from './telegram.js';
import * as T from './texts.js';

export interface NotifierDeps {
  readonly backend: BotBackend;
  readonly telegram: TelegramApi;
  readonly logger?: { error(message: string, error: unknown): void };
  readonly clock?: () => InstantInput;
  /** false — без тихих годин (інтеграційні тести, що йдуть у будь-який час доби). */
  readonly quietHours?: boolean;
  /** Фаза 9: AI-коментар у дайджестах. */
  readonly ai?: AiProvider | null;
}

/** Текст алерту бюджету (і в картці бота, і в push). */
export function budgetAlertText(line: BudgetLine): string {
  const name = line.category ? `«${line.category.name}»` : 'загальний';
  return line.status === 'exceeded'
    ? `🚨 Бюджет ${name} перевищено: ${T.money(line.spent)} з ${T.money(line.limit)}.`
    : `⚠️ Бюджет ${name}: використано ${String(Math.round(line.usedPct))}% (${T.money(line.spent)} з ${T.money(line.limit)}).`;
}

/** Рядки бюджету, що потребують алерту: спершу перевищені. */
export function alertLines(lines: readonly BudgetLine[]): BudgetLine[] {
  return lines
    .filter((l) => l.status !== 'ok')
    .sort((a, b) => Number(b.status === 'exceeded') - Number(a.status === 'exceeded'));
}

/** Тихі години для push-алертів (рішення фази 6): 22:00–8:00 за часом household. */
export const QUIET_FROM_HOUR = 22;
export const QUIET_TO_HOUR = 8;

function localParts(timeZone: string, at: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return {
    y: get('year'),
    m: get('month'),
    d: get('day'),
    h: get('hour'),
    min: get('minute'),
    s: get('second'),
  };
}

/** Зсув часової зони (мс) у момент `at`. */
function offsetMs(timeZone: string, at: Date): number {
  const p = localParts(timeZone, at);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * Якщо зараз тихі години в `timeZone` — момент найближчої 08:00 за місцевим часом; інакше null.
 * Невідома зона — без тихих годин (краще надіслати, ніж загубити).
 */
export function quietUntil(timeZone: string, at: Date): Date | null {
  let p;
  try {
    p = localParts(timeZone, at);
  } catch {
    return null;
  }
  if (p.h >= QUIET_TO_HOUR && p.h < QUIET_FROM_HOUR) return null;
  const day = p.h >= QUIET_FROM_HOUR ? p.d + 1 : p.d;
  const guess = Date.UTC(p.y, p.m - 1, day, QUIET_TO_HOUR, 0, 0);
  // двічі: зсув у цільовий момент (перехід на літній/зимовий час уночі)
  let target = guess - offsetMs(timeZone, at);
  target = guess - offsetMs(timeZone, new Date(target));
  return new Date(target);
}

/**
 * Позначити алерт рядка бюджету (рішення фази 6 — лише при перетині порогу): кожен рівень —
 * один раз за бюджетний місяць. Перевищення одразу «закриває» й попередження, щоб після нього
 * не прийшло запізніле «використано 80%». true — рівень новий, треба повідомити.
 */
export async function claimCrossing(
  alerts: AlertStore,
  line: BudgetLine,
  month: ReturnType<typeof monthStartOf>,
  localDate: ReturnType<typeof todayIn>,
): Promise<boolean> {
  if (line.status === 'exceeded') {
    const fresh = await alerts.claim({
      budgetId: line.budget.id,
      month,
      level: 'exceeded',
      localDate,
    });
    await alerts.claim({ budgetId: line.budget.id, month, level: 'warning', localDate });
    return fresh;
  }
  if (line.status !== 'warning') return false;
  return alerts.claim({ budgetId: line.budget.id, month, level: 'warning', localDate });
}

/**
 * Алерти бюджетів у Telegram (рішення фази 5). Задачі ставить тригер на транзакціях; тут для
 * кожного учасника з Telegram рахуємо бюджети ВІД ЙОГО ІМЕНІ (видимі йому витрати) і шлемо
 * новий алерт. Дедуплікація в БД: кожен рівень раз на бюджетний місяць (фаза 6 — лише перетин
 * порогу, без щоденних нагадувань). У тихі години задачу відкладаємо до 08:00 (не губимо).
 */
export function createBudgetNotifier(deps: NotifierDeps) {
  const clock = deps.clock ?? now;
  const log = deps.logger ?? {
    error: (m: string, e: unknown) => {
      console.error(m, e);
    },
  };

  /** Алерти одного користувача для household і дня; повертає надіслані тексти. */
  async function checkFor(
    session: BotSession,
    householdId: string,
    localDate: string,
    send: ((text: string) => Promise<void>) | null,
  ): Promise<string[]> {
    const households = await session.services.households.list();
    const household = households.find((h) => h.id === householdId && h.deletedAt === null);
    if (!household) return [];
    const monthKey = householdMonthOf(
      localDate as Parameters<typeof householdMonthOf>[0],
      household.settings.monthStartDay,
    ).key;
    const overview = await session.services.budgets.overview({ householdId, monthKey });
    const lines = alertLines([...(overview.total ? [overview.total] : []), ...overview.categories]);
    const today = todayIn(household.settings.timeZone, clock());
    const sent: string[] = [];
    for (const line of lines) {
      const fresh = await claimCrossing(session.alerts, line, monthStartOf(monthKey), today);
      if (!fresh) continue;
      const suffix =
        households.filter((h) => h.deletedAt === null).length > 1 ? ` (${household.name})` : '';
      const text = `${budgetAlertText(line)}${suffix}`;
      sent.push(text);
      if (send) await send(text);
    }
    return sent;
  }

  return {
    checkFor,

    /**
     * Розібрати чергу: викликає Edge Function за cron (`schedules` — ще й розклад платежів і
     * дайджестів, якщо в БД немає pg_cron) і бот після кожного збереження.
     */
    async drain(
      limit = 20,
      options: { schedules?: boolean } = {},
    ): Promise<{ jobs: number; sent: number }> {
      if (options.schedules) {
        await deps.backend.runSchedules().catch((error: unknown) => {
          log.error('schedules failed', error);
        });
      }
      const jobs = await deps.backend.claimBudgetJobs(limit);
      let sent = 0;
      const at = new Date(instantToISO(clock()));
      const planned = await drainPlanning(limit, at);
      for (const job of jobs) {
        const until =
          deps.quietHours !== false && job.timeZone ? quietUntil(job.timeZone, at) : null;
        if (until) {
          await deps.backend.deferJob(job.id, until.toISOString()).catch((error: unknown) => {
            log.error(`budget job ${job.id} defer failed`, error);
          });
          continue;
        }
        try {
          for (const r of await deps.backend.budgetRecipients(job.householdId)) {
            const session = await deps.backend.session(r.userId);
            const texts = await checkFor(session, job.householdId, job.localDate, async (text) => {
              await deps.telegram.sendMessage({ chat_id: r.chatId, text });
            });
            sent += texts.length;
          }
          await deps.backend.finishJob(job.id, null);
        } catch (error) {
          log.error(`budget job ${job.id} failed`, error);
          await deps.backend
            .finishJob(job.id, error instanceof Error ? error.message : String(error))
            .catch(() => undefined);
        }
      }
      return { jobs: jobs.length + planned.jobs, sent: sent + planned.sent };
    },
  };

  /** Задачі фази 7: нагадування про платежі, зміни цін, дайджест (тихі години — так само). */
  async function drainPlanning(limit: number, at: Date): Promise<{ jobs: number; sent: number }> {
    const planning = createPlanningJobs({
      backend: deps.backend,
      telegram: deps.telegram,
      at: () => at,
      ai: deps.ai ?? null,
      log,
    });
    let count = 0;
    let sent = 0;
    for (const kind of [
      'recurring_due',
      'price_check',
      'weekly_digest',
      'monthly_digest',
      'ai_cost_alert',
    ] as const) {
      const jobs = await deps.backend.claimJobs(kind, limit);
      count += jobs.length;
      for (const job of jobs) {
        const until =
          deps.quietHours !== false && job.timeZone ? quietUntil(job.timeZone, at) : null;
        if (until) {
          await deps.backend.deferJob(job.id, until.toISOString()).catch((error: unknown) => {
            log.error(`${kind} job ${job.id} defer failed`, error);
          });
          continue;
        }
        try {
          sent += await planning.handle(job);
          await deps.backend.finishJob(job.id, null);
        } catch (error) {
          log.error(`${kind} job ${job.id} failed`, error);
          await deps.backend
            .finishJob(job.id, error instanceof Error ? error.message : String(error))
            .catch(() => undefined);
        }
      }
    }
    return { jobs: count, sent };
  }
}

export type BudgetNotifier = ReturnType<typeof createBudgetNotifier>;
