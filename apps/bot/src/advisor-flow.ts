import { type AiProvider, askAdvisor } from '@crab/ai';
import { onAiInjection } from './ai-security.js';
import {
  ConflictError,
  type InstantInput,
  NotFoundError,
  type RateLimitResult,
  ValidationError,
} from '@crab/core';
import { aiRateLimitedText } from './texts.js';
import type { FlowCtx } from './receipt-flow.js';
import type { InlineKeyboard, TelegramApi, TgCallbackQuery } from './telegram.js';

/**
 * Фаза 9: AI-порадник у Telegram. `/ask <питання>` або текст, що закінчується «?». Відповідь —
 * з періодом і фільтрами; бюджет чи ціль — лише картка з кнопками «✅ Підтвердити» / «Скасувати»
 * (`adv:<uuid>:ok|no`, ≤ 64 байти).
 */
export interface AdvisorFlowDeps {
  readonly telegram: TelegramApi;
  readonly ai: AiProvider | null;
  readonly log: { error(message: string, error: unknown): void };
  readonly clock?: () => InstantInput;
  /** Фаза 10: ліміт частоти AI household (порадник рахується як AI-запит). */
  readonly aiRate?: (ctx: FlowCtx) => Promise<RateLimitResult | null>;
}

export const ASK_HELP = [
  'Запитайте порадника про свої фінанси, наприклад:',
  '• /ask скільки ми витратили на кафе цього місяця?',
  '• чому зросли витрати на продукти?',
  '• як справи з бюджетами?',
  '• постав бюджет на таксі 1500',
  '',
  'Числа беру лише з ваших даних і завжди називаю період та фільтри. Бюджет чи ціль створю тільки після вашого «✅ Підтвердити».',
].join('\n');

const TELEGRAM_LIMIT = 4000;

export function advisorKeyboard(actionIds: readonly string[]): InlineKeyboard {
  return {
    inline_keyboard: actionIds.map((id) => [
      { text: '✅ Підтвердити', callback_data: `adv:${id}:ok` },
      { text: 'Скасувати', callback_data: `adv:${id}:no` },
    ]),
  };
}

export function createAdvisorFlow(deps: AdvisorFlowDeps) {
  const { telegram, log } = deps;

  async function ask(ctx: FlowCtx, question: string): Promise<void> {
    const q = question.trim();
    if (q === '') {
      await telegram.sendMessage({ chat_id: ctx.chatId, text: ASK_HELP });
      return;
    }
    if (deps.ai && deps.aiRate) {
      const limited = await deps.aiRate(ctx);
      if (limited) {
        await telegram.sendMessage({
          chat_id: ctx.chatId,
          text: aiRateLimitedText(limited.retryAfterSec),
        });
        return;
      }
    }
    if (deps.ai)
      await telegram
        .sendChatAction({ chat_id: ctx.chatId, action: 'typing' })
        .catch(() => undefined);
    const turn = await askAdvisor(
      {
        provider: deps.ai,
        services: ctx.services,
        household: ctx.household,
        channel: 'telegram',
        recordCalls: async (calls) => {
          await ctx.session.llmCalls.record(ctx.household.id, calls);
        },
        onError: (m, e) => {
          log.error(m, e);
        },
        onSecurity: onAiInjection(log),
        ...(deps.clock ? { clock: deps.clock } : {}),
      },
      q,
    );
    const text =
      turn.answer.content.length > TELEGRAM_LIMIT
        ? `${turn.answer.content.slice(0, TELEGRAM_LIMIT)}…`
        : turn.answer.content;
    const pending = turn.actions.filter((a) => a.status === 'pending').map((a) => a.id);
    await telegram.sendMessage({
      chat_id: ctx.chatId,
      text,
      ...(pending.length > 0 ? { reply_markup: advisorKeyboard(pending) } : {}),
    });
  }

  /** Кнопка картки дії: підтвердити (виконати від імені користувача) або скасувати. */
  async function onButton(ctx: FlowCtx, q: TgCallbackQuery, data: string): Promise<string> {
    const [, actionId = '', op = ''] = data.split(':');
    const hid = ctx.household.id;
    let line: string;
    let notice: string;
    try {
      if (op === 'ok') {
        const a = await ctx.services.advisor.confirm(hid, actionId);
        line = `✅ Збережено: ${a.summary}`;
        notice = a.kind === 'budget' ? 'Бюджет збережено' : 'Ціль створено';
      } else {
        const a = await ctx.services.advisor.cancel(hid, actionId);
        line = `❌ Скасовано: ${a.summary}`;
        notice = 'Скасовано';
      }
    } catch (error) {
      if (error instanceof ConflictError) return 'Цю пропозицію вже вирішено.';
      if (error instanceof NotFoundError) return 'Пропозицію не знайдено.';
      if (error instanceof ValidationError) return 'Не вдалося зберегти: перевірте дані в Crab.';
      throw error;
    }
    const message = q.message;
    if (message) {
      const original = message.text ?? '';
      await telegram
        .editMessageText({
          chat_id: ctx.chatId,
          message_id: message.message_id,
          text: `${original}\n\n${line}`.slice(0, TELEGRAM_LIMIT),
          reply_markup: {
            inline_keyboard: (message.reply_markup?.inline_keyboard ?? []).filter(
              (row) => !row.some((b) => b.callback_data.startsWith(`adv:${actionId}:`)),
            ),
          },
        })
        .catch((e: unknown) => {
          log.error('advisor card edit failed', e);
        });
    }
    return notice;
  }

  return { ask, onButton };
}
