import { type AiProvider, digestComment } from '@crab/ai';
import { onAiInjection } from './ai-security.js';
import { type LocalDate, addDays, parseLocalDate, today as todayIn } from '@crab/core';
import type { BotBackend, BotSession, QueueJob } from './backend.js';
import { priceKeyboard, reminderKeyboard } from './planning-flow.js';
import {
  digestText,
  monthlyDigestText,
  priceChangeText,
  reminderText,
  withComment,
} from './planning-texts.js';
import { aiCostAlertText } from './texts.js';
import type { TelegramApi } from './telegram.js';

function payloadDate(job: QueueJob, key: string): LocalDate | null {
  const v = job.payload[key];
  if (typeof v !== 'string') return null;
  try {
    return parseLocalDate(v);
  } catch {
    return null;
  }
}

/**
 * Обробка задач фази 7 (одна задача → скільки повідомлень надіслано). Кожне повідомлення
 * рахується від імені отримувача (RLS): він бачить лише свої й спільні дані.
 */
export function createPlanningJobs(deps: {
  backend: BotBackend;
  telegram: TelegramApi;
  at: () => Date;
  /** Фаза 9: AI-коментар над цифрами дайджесту; null — лише цифри. */
  ai?: AiProvider | null;
  log?: { error(message: string, error: unknown): void };
}) {
  const { backend, telegram } = deps;
  const ai = deps.ai ?? null;

  /**
   * Короткий AI-коментар (рішення фази 9, п. 4). Спільний денний ліміт household вичерпано, AI
   * впав чи назвав число не з дайджесту — дайджест іде лише з цифрами (п. 8).
   */
  async function comment(session: BotSession, householdId: string, text: string) {
    if (!ai) return null;
    try {
      const res = await digestComment({
        provider: ai,
        digestText: text,
        allowed: async () => {
          const u = await session.services.households.aiUsage(householdId);
          return u.spentUsd < u.limitUsd;
        },
        ...(deps.log ? { onSecurity: onAiInjection(deps.log) } : {}),
      });
      if (res.calls.length > 0) await session.llmCalls.record(householdId, res.calls);
      return res.comment;
    } catch (error) {
      deps.log?.error('digest comment failed', error);
      return null;
    }
  }

  async function recurringDue(job: QueueJob): Promise<number> {
    const occurrenceId = job.payload.occurrence_id;
    if (typeof occurrenceId !== 'string') return 0;
    const r = await backend.recurringReminder(occurrenceId);
    if (!r) return 0; // уже записали/пропустили або нагадування вимкнені
    const today = todayIn(job.timeZone ?? 'Europe/Kyiv', deps.at());
    await telegram.sendMessage({
      chat_id: r.chatId,
      text: reminderText(r, today),
      reply_markup: reminderKeyboard(r.occurrenceId),
    });
    return 1;
  }

  async function priceCheck(job: QueueJob): Promise<number> {
    const date = payloadDate(job, 'local_date');
    if (!date) return 0;
    let sent = 0;
    for (const rcp of await backend.budgetRecipients(job.householdId)) {
      const session = await backend.session(rcp.userId);
      const changes = await session.services.recurring.priceChanges({
        householdId: job.householdId,
        since: addDays(date, -1),
      });
      for (const c of changes) {
        if (!(await session.alerts.claimPrice(c.transactionId))) continue;
        await telegram.sendMessage({
          chat_id: rcp.chatId,
          text: priceChangeText(c, c.paymentId !== null),
          ...(c.paymentId ? { reply_markup: priceKeyboard(c.paymentId, c.current.amount) } : {}),
        });
        sent += 1;
      }
    }
    return sent;
  }

  async function weeklyDigest(job: QueueJob): Promise<number> {
    const weekStart = payloadDate(job, 'week_start');
    if (!weekStart) return 0;
    let sent = 0;
    for (const rcp of await backend.digestRecipients(job.householdId)) {
      const session = await backend.session(rcp.userId);
      const households = (await session.services.households.list()).filter(
        (h) => h.deletedAt === null,
      );
      if (!households.some((h) => h.id === job.householdId)) continue;
      const digest = await session.services.digest.weekly({
        householdId: job.householdId,
        weekStart,
      });
      const text = digestText(digest, households.length > 1);
      await telegram.sendMessage({
        chat_id: rcp.chatId,
        text: withComment(text, await comment(session, job.householdId, text)),
      });
      sent += 1;
    }
    return sent;
  }

  /** Фаза 9: підсумок завершеного бюджетного місяця — кожному отримувачу під його RLS. */
  async function monthlyDigest(job: QueueJob): Promise<number> {
    const monthKey = job.payload.month_key;
    if (typeof monthKey !== 'string' || !/^\d{4}-\d{2}$/.test(monthKey)) return 0;
    let sent = 0;
    for (const rcp of await backend.digestRecipients(job.householdId)) {
      const session = await backend.session(rcp.userId);
      const households = (await session.services.households.list()).filter(
        (h) => h.deletedAt === null,
      );
      if (!households.some((h) => h.id === job.householdId)) continue;
      const digest = await session.services.digest.monthly({
        householdId: job.householdId,
        monthKey,
      });
      const text = monthlyDigestText(digest, households.length > 1);
      await telegram.sendMessage({
        chat_id: rcp.chatId,
        text: withComment(text, await comment(session, job.householdId, text)),
      });
      sent += 1;
    }
    return sent;
  }

  /**
   * Фаза 10 (рішення 67): витрати household на AI перетнули поріг денного ліміту → повідомлення
   * власнику (owner) у Telegram. Задачу ставить тригер на llm_calls; кожен поріг — раз на день.
   */
  async function aiCostAlert(job: QueueJob): Promise<number> {
    const threshold = Number(job.payload.threshold);
    const spent = Number(job.payload.spent_usd);
    const limit = Number(job.payload.limit_usd);
    if (![50, 80, 100].includes(threshold) || !Number.isFinite(spent) || !Number.isFinite(limit))
      return 0;
    let sent = 0;
    for (const rcp of await backend.ownerRecipients(job.householdId)) {
      const session = await backend.session(rcp.userId);
      const households = (await session.services.households.list()).filter(
        (h) => h.deletedAt === null,
      );
      const household = households.find((h) => h.id === job.householdId);
      if (!household) continue;
      await telegram.sendMessage({
        chat_id: rcp.chatId,
        text: aiCostAlertText({
          name: household.name,
          threshold,
          spentUsd: spent,
          limitUsd: limit,
        }),
      });
      sent += 1;
    }
    return sent;
  }

  return {
    handle(job: QueueJob): Promise<number> {
      switch (job.kind) {
        case 'recurring_due':
          return recurringDue(job);
        case 'price_check':
          return priceCheck(job);
        case 'weekly_digest':
          return weeklyDigest(job);
        case 'monthly_digest':
          return monthlyDigest(job);
        case 'ai_cost_alert':
          return aiCostAlert(job);
      }
    },
  };
}
