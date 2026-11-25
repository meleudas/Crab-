import {
  ConflictError,
  DomainError,
  type LocalDate,
  NotFoundError,
  ValidationError,
  money,
  parseAmountText,
} from '@crab/core';
import type { Draft, DraftPayload } from './drafts.js';
import { goalLine, monthOf, pendingLine, upcomingLine } from './planning-texts.js';
import type { FlowCtx } from './receipt-flow.js';
import type { InlineButton, InlineKeyboard, TelegramApi, TgCallbackQuery } from './telegram.js';
import * as T from './texts.js';

export interface PlanningFlowDeps {
  readonly telegram: TelegramApi;
  readonly log: { error(message: string, error: unknown): void };
  budgetWarning(
    ctx: FlowCtx,
    date: LocalDate,
    categoryIds: readonly (string | null)[],
  ): Promise<string | null>;
  /** Після запису платежу: розібрати чергу алертів. */
  afterSave(): Promise<void>;
}

const btn = (text: string, data: string): InlineButton => ({ text, callback_data: data });

/** Кнопки нагадування: callback ≤ 64 байти (`rc:<uuid>:r` — 41). */
export function reminderKeyboard(occurrenceId: string): InlineKeyboard {
  return {
    inline_keyboard: [
      [btn('✅ Записати', `rc:${occurrenceId}:r`), btn('⏭ Пропустити', `rc:${occurrenceId}:s`)],
    ],
  };
}

/** «Оновити суму» регулярного платежу після зміни ціни: `rp:<uuid>:<мінімальні одиниці>`. */
export function priceKeyboard(paymentId: string, amountMinor: bigint): InlineKeyboard {
  return {
    inline_keyboard: [[btn('🔄 Оновити суму', `rp:${paymentId}:${String(amountMinor)}`)]],
  };
}

function emptyPayload(goal: { goalId: string; name: string }): DraftPayload {
  return {
    type: 'expense',
    amount: null,
    amountOptions: null,
    amountInput: null,
    currency: null,
    accountId: null,
    categoryId: null,
    fromAccountId: null,
    toAccountId: null,
    localDate: null,
    occurredAt: new Date().toISOString(),
    note: null,
    raw: '',
    fxRate: null,
    goal,
  };
}

/**
 * Фаза 7 у боті: /goals і «➕ Внесок» (явна дія, рішення п. 1), /payments, кнопки нагадувань
 * «Записати» / «Пропустити» (п. 3) і «Оновити суму» після зміни ціни (п. 4).
 */
export function createPlanningFlow(deps: PlanningFlowDeps) {
  const { telegram } = deps;

  async function send(chatId: number, text: string, keyboard?: InlineKeyboard) {
    return telegram.sendMessage({
      chat_id: chatId,
      text,
      ...(keyboard ? { reply_markup: keyboard } : {}),
    });
  }

  async function edit(q: TgCallbackQuery, text: string, keyboard?: InlineKeyboard) {
    const m = q.message;
    if (!m) return;
    await telegram.editMessageText({
      chat_id: m.chat.id,
      message_id: m.message_id,
      text,
      reply_markup: keyboard ?? { inline_keyboard: [] },
    });
  }

  async function cmdGoals(ctx: FlowCtx): Promise<void> {
    const o = await ctx.services.goals.overview(ctx.household.id);
    if (o.goals.length === 0) {
      await send(
        ctx.chatId,
        'Цілей ще немає. Створіть ціль у Crabs → Цілі (назва, сума, дедлайн, рахунок, пріоритет) — тут зʼявиться прогрес і кнопка «Внесок».',
      );
      return;
    }
    const savings = o.savings.monthly
      ? `Середні заощадження: ${T.money(o.savings.monthly)}/міс (за ${String(o.savings.months.filter((m) => m.transactions > 0).length)} міс.)`
      : 'Середніх заощаджень ще немає (потрібен хоча б один повний місяць обліку).';
    const lines = ['🎯 Цілі', savings, '', ...o.goals.map(goalLine)];
    const keyboard: InlineKeyboard = {
      inline_keyboard: o.goals
        .filter((v) => v.status !== 'achieved')
        .slice(0, 8)
        .map((v) => [btn(`➕ Внесок: ${v.goal.name.slice(0, 40)}`, `g:${v.goal.id}:c`)]),
    };
    await send(ctx.chatId, lines.join('\n'), keyboard);
  }

  async function cmdPayments(ctx: FlowCtx): Promise<void> {
    const [pending, upcoming] = await Promise.all([
      ctx.services.recurring.pending(ctx.household.id),
      ctx.services.recurring.upcoming({ householdId: ctx.household.id, days: 7 }),
    ]);
    const future = upcoming.filter((u) => u.occurrenceId === null);
    if (pending.length === 0 && future.length === 0) {
      await send(
        ctx.chatId,
        'Найближчим тижнем регулярних платежів немає. Додати платіж (оренда, підписки, кредит) можна в Crabs → Платежі.',
      );
      return;
    }
    const lines: string[] = [];
    if (pending.length > 0) {
      lines.push('🔔 Чекають запису:', ...pending.map((p) => pendingLine(p, ctx.today)));
    }
    if (future.length > 0) {
      if (lines.length > 0) lines.push('');
      lines.push('📆 Наступні 7 днів:', ...future.map(upcomingLine));
    }
    const keyboard: InlineKeyboard = {
      inline_keyboard: pending
        .slice(0, 5)
        .map((p) => [
          btn(`✅ ${p.payment.name.slice(0, 24)}`, `rc:${p.occurrence.id}:r`),
          btn('⏭ Пропустити', `rc:${p.occurrence.id}:s`),
        ]),
    };
    await send(ctx.chatId, lines.join('\n'), keyboard);
  }

  /** Кнопки `g:`, `gu:`, `rc:`, `rp:`; повертає текст підказки для answerCallbackQuery. */
  async function onButton(
    ctx: FlowCtx,
    q: TgCallbackQuery,
    data: string,
  ): Promise<string | undefined> {
    const [prefix = '', id = '', op = ''] = data.split(':');
    try {
      switch (prefix) {
        case 'g':
          return await askContribution(ctx, id);
        case 'gu':
          await ctx.services.goals.removeContribution(id);
          await edit(q, '↩️ Внесок скасовано.');
          return 'Скасовано';
        case 'rc':
          return op === 'r' ? await record(ctx, q, id) : await skip(ctx, q, id);
        case 'rp':
          return await updateAmount(ctx, q, id, op);
        default:
          return undefined;
      }
    } catch (error) {
      if (error instanceof ConflictError) {
        await edit(q, `${q.message?.text ?? ''}\n\nℹ️ Уже оброблено.`);
        return 'Уже оброблено';
      }
      if (error instanceof NotFoundError) {
        await edit(q, `${q.message?.text ?? ''}\n\nℹ️ Не знайдено (видалено?).`);
        return 'Не знайдено';
      }
      if (error instanceof DomainError) return 'Не вдалося — спробуйте у web';
      throw error;
    }
  }

  async function askContribution(ctx: FlowCtx, goalId: string): Promise<string | undefined> {
    const o = await ctx.services.goals.overview(ctx.household.id);
    const v = o.goals.find((x) => x.goal.id === goalId);
    if (!v) return 'Ціль не знайдено';
    await ctx.session.drafts.cancelPending(ctx.chatId);
    const d = await ctx.session.drafts.create({
      householdId: ctx.household.id,
      chatId: ctx.chatId,
      kind: 'goal',
      payload: emptyPayload({ goalId, name: v.goal.name }),
    });
    const sent = await send(
      ctx.chatId,
      `Скільки внести в «${v.goal.name}»? Напишіть суму, наприклад 5000.\nЗняти з цілі — зі знаком мінус: -2000. /cancel — скасувати.`,
    );
    await ctx.session.drafts.update(d.id, { awaiting: 'amount', messageId: sent.message_id });
    return undefined;
  }

  /** Сума внеску текстом; false — це не сума (обробимо як новий запис). */
  async function onText(ctx: FlowCtx, d: Draft, text: string): Promise<boolean> {
    const goal = d.payload.goal;
    if (!goal) return false;
    const trimmed = text.trim();
    const withdraw = /^[-−–]/.test(trimmed);
    const parsed = parseAmountText(
      withdraw ? trimmed.slice(1) : trimmed,
      ctx.household.settings.baseCurrency,
    );
    if (parsed?.kind !== 'exact') {
      await ctx.session.drafts.update(d.id, { status: 'cancelled', awaiting: null });
      return false;
    }
    try {
      const { contribution, goal: g } = await ctx.services.goals.contribute({
        householdId: d.householdId,
        goalId: goal.goalId,
        amount: parsed.value,
        withdraw,
      });
      await ctx.session.drafts.update(d.id, {
        status: 'saved',
        awaiting: null,
        resultId: contribution.id,
      });
      const pct = g.target.amount > 0n ? Number((g.saved.amount * 100n) / g.target.amount) : 0;
      await send(
        ctx.chatId,
        [
          withdraw
            ? `✅ Знято ${T.money(money(-contribution.amount.amount, contribution.amount.currency))} з «${g.name}».`
            : `✅ Внесок ${T.money(contribution.amount)} у «${g.name}».`,
          `Накопичено ${T.money(g.saved)} з ${T.money(g.target)} (${String(pct)}%).`,
        ].join('\n'),
        { inline_keyboard: [[btn('↩️ Скасувати внесок', `gu:${contribution.id}`)]] },
      );
    } catch (error) {
      if (error instanceof ValidationError) {
        await ctx.session.drafts.update(d.id, { status: 'cancelled', awaiting: null });
        await send(ctx.chatId, 'Не вдалося зберегти внесок: ціль в архіві або сума некоректна.');
        return true;
      }
      throw error;
    }
    return true;
  }

  async function record(ctx: FlowCtx, q: TgCallbackQuery, occurrenceId: string) {
    const tx = await ctx.services.recurring.record({ occurrenceId });
    const warning = await deps.budgetWarning(ctx, tx.localDate, [tx.categoryId]).catch(() => null);
    await edit(
      q,
      [
        `✅ Записано: ${tx.note ?? tx.merchant ?? 'платіж'} — ${T.money(tx.amount)} (${T.dateText(tx.localDate, ctx.today)}).`,
        'Скасувати — /undo.',
        ...(warning ? ['', warning] : []),
      ].join('\n'),
    );
    await deps.afterSave().catch((e: unknown) => {
      deps.log.error('notifier after recurring record failed', e);
    });
    return 'Записано';
  }

  async function skip(_ctx: FlowCtx, q: TgCallbackQuery, occurrenceId: string) {
    await _ctx.services.recurring.skip(occurrenceId);
    const first = (q.message?.text ?? '').split('\n')[0] ?? '';
    await edit(q, `${first}\n⏭ Пропущено — ліміт більше не резервує цю суму.`);
    return 'Пропущено';
  }

  async function updateAmount(ctx: FlowCtx, q: TgCallbackQuery, paymentId: string, minor: string) {
    if (!/^\d{1,15}$/.test(minor)) return undefined;
    const households = await ctx.services.households.list();
    for (const h of households) {
      if (h.deletedAt !== null) continue;
      const p = (await ctx.services.recurring.list(h.id)).find((x) => x.id === paymentId);
      if (!p) continue;
      const amount = money(BigInt(minor), p.amount.currency);
      await ctx.services.recurring.update(h.id, p.id, { amount });
      await edit(
        q,
        `${q.message?.text ?? ''}\n\n✅ Суму «${p.name}» оновлено: ${T.money(amount)}.`,
      );
      return 'Оновлено';
    }
    throw new NotFoundError('Recurring payment not found');
  }

  return { cmdGoals, cmdPayments, onButton, onText, monthOf };
}

export type PlanningFlow = ReturnType<typeof createPlanningFlow>;
