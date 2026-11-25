import { type LocalDate, addDays, parseLocalDate, today as todayIn } from '@crab/core';
import type { BotBackend, QueueJob } from './backend.js';
import { priceKeyboard, reminderKeyboard } from './planning-flow.js';
import { digestText, priceChangeText, reminderText } from './planning-texts.js';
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
}) {
  const { backend, telegram } = deps;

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
      await telegram.sendMessage({
        chat_id: rcp.chatId,
        text: digestText(digest, households.length > 1),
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
      }
    },
  };
}
