import {
  type BudgetLine,
  type InstantInput,
  householdMonthOf,
  monthStartOf,
  now,
  today as todayIn,
} from '@crab/core';
import type { AlertLevel, BotBackend, BotSession } from './backend.js';
import type { TelegramApi } from './telegram.js';
import * as T from './texts.js';

export interface NotifierDeps {
  readonly backend: BotBackend;
  readonly telegram: TelegramApi;
  readonly logger?: { error(message: string, error: unknown): void };
  readonly clock?: () => InstantInput;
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

/**
 * Алерти бюджетів у Telegram (рішення фази 5). Задачі ставить тригер на транзакціях; тут для
 * кожного учасника з Telegram рахуємо бюджети ВІД ЙОГО ІМЕНІ (видимі йому витрати) і шлемо
 * новий алерт. Дедуплікація в БД: кожен рівень раз на бюджетний місяць і не частіше 1 разу на день.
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
      const fresh = await session.alerts.claim({
        budgetId: line.budget.id,
        month: monthStartOf(monthKey),
        level: line.status as AlertLevel,
        localDate: today,
      });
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

    /** Розібрати чергу: викликає Edge Function за cron і бот після кожного збереження. */
    async drain(limit = 20): Promise<{ jobs: number; sent: number }> {
      const jobs = await deps.backend.claimBudgetJobs(limit);
      let sent = 0;
      for (const job of jobs) {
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
      return { jobs: jobs.length, sent };
    },
  };
}

export type BudgetNotifier = ReturnType<typeof createBudgetNotifier>;
