import type { DestructiveAction, FinanceServices } from '@crab/core';

const pending = new Map<number, { confirmationId: string }>();

export interface DestructiveFlowContext {
  chatId: number;
  services: FinanceServices;
}

/**
 * Підтвердження критичних видалень у боті: лист із кодом, користувач надсилає код
 * або відкриває посилання. Самі дії стартують через start().
 */
export function createDestructiveFlow(send: (chatId: number, text: string) => Promise<unknown>) {
  return {
    async start(
      ctx: DestructiveFlowContext,
      input: { action: DestructiveAction; householdId: string; targets: readonly string[] },
    ): Promise<void> {
      const challenge = await ctx.services.destructive.request({
        action: input.action,
        householdId: input.householdId,
        targets: [...input.targets],
      });
      pending.set(ctx.chatId, { confirmationId: challenge.id });
      await send(
        ctx.chatId,
        [
          'Щоб підтвердити видалення, перевірте пошту',
          `${challenge.preview.emailMasked}.`,
          'Надішліть 6-цифровий код відповіддю або командою /confirm 123456.',
          'Або відкрийте посилання з листа.',
        ].join(' '),
      );
    },

    /** true — текст оброблено як код підтвердження (не треба трактувати як новий запис). */
    async handleCode(ctx: DestructiveFlowContext, text: string): Promise<boolean> {
      const wait = pending.get(ctx.chatId);
      if (!wait) {
        if (/^\/confirm(?:\s|$)/.test(text)) {
          await send(
            ctx.chatId,
            'Зараз немає видалення, яке чекає на код. Спочатку запросіть дію.',
          );
          return true;
        }
        return false;
      }
      const code = text.replace(/^\/confirm\s+/i, '').trim();
      if (!/^\d{6}$/.test(code)) {
        if (/^\/confirm/i.test(text)) {
          await send(ctx.chatId, 'Надішліть 6-цифровий код з листа: /confirm 123456');
          return true;
        }
        return false;
      }
      try {
        await ctx.services.destructive.execute(wait.confirmationId, { code });
        pending.delete(ctx.chatId);
        await send(ctx.chatId, 'Видалення підтверджено.');
      } catch {
        await send(
          ctx.chatId,
          'Невірний або прострочений код. Перевірте лист, або надішліть /confirm з новим кодом після повторного запиту.',
        );
      }
      return true;
    },

    clear(chatId: number): void {
      pending.delete(chatId);
    },
  };
}
