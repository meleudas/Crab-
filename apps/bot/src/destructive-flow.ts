import type { DestructiveAction, FinanceServices } from '@crab/core';

type Pending =
  | { kind: 'email'; confirmationId: string }
  | {
      kind: 'typed';
      phrase: string;
      action: DestructiveAction;
      householdId: string;
      targets: readonly string[];
    };

const pending = new Map<number, Pending>();

export interface DestructiveFlowContext {
  chatId: number;
  services: FinanceServices;
}

/**
 * Підтвердження критичних видалень у боті.
 * З поштою: лист із кодом, користувач надсилає /confirm 123456 або відкриває посилання.
 * Без пошти: треба надіслати /confirm і точну назву (не саму назву без команди —
 * інакше звичайні записи витрат були б перехоплені).
 */
export function createDestructiveFlow(send: (chatId: number, text: string) => Promise<unknown>) {
  return {
    async start(
      ctx: DestructiveFlowContext,
      input: { action: DestructiveAction; householdId: string; targets: readonly string[] },
    ): Promise<void> {
      const preview = await ctx.services.destructive.preview({
        action: input.action,
        householdId: input.householdId,
        targets: [...input.targets],
      });
      if (!preview.requiresEmail && !preview.requiresTypedConfirm) {
        await ctx.services.destructive.executeDirect({
          action: input.action,
          householdId: input.householdId,
          targets: [...preview.targetIds],
        });
        await send(ctx.chatId, 'Видалення підтверджено.');
        return;
      }
      if (preview.requiresTypedConfirm) {
        const phrase = preview.confirmPhrase ?? 'видалити';
        pending.set(ctx.chatId, {
          kind: 'typed',
          phrase,
          action: input.action,
          householdId: input.householdId,
          targets: [...preview.targetIds],
        });
        await send(
          ctx.chatId,
          [
            'Щоб підтвердити видалення, надішліть команду з точною назвою (регістр має збігатися):',
            `/confirm ${phrase}`,
            'Саму назву без /confirm бот не прийме — щоб не сплутати з записом витрати.',
          ].join('\n'),
        );
        return;
      }
      const challenge = await ctx.services.destructive.request({
        action: input.action,
        householdId: input.householdId,
        targets: [...preview.targetIds],
      });
      pending.set(ctx.chatId, { kind: 'email', confirmationId: challenge.id });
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

    /** true — текст оброблено як підтвердження (не треба трактувати як новий запис). */
    async handleCode(ctx: DestructiveFlowContext, text: string): Promise<boolean> {
      const wait = pending.get(ctx.chatId);
      if (!wait) {
        if (/^\/confirm(?:\s|$)/.test(text)) {
          await send(
            ctx.chatId,
            'Зараз немає видалення, яке чекає на підтвердження. Спочатку запросіть дію.',
          );
          return true;
        }
        return false;
      }
      if (wait.kind === 'typed') {
        // Лише /confirm <назва> — голе імʼя не вважаємо підтвердженням.
        if (!/^\/confirm(?:\s|$)/i.test(text)) return false;
        const typed = text.replace(/^\/confirm\s+/i, '').trim();
        if (!typed) {
          await send(ctx.chatId, `Надішліть /confirm ${wait.phrase}`);
          return true;
        }
        if (typed !== wait.phrase) {
          await send(
            ctx.chatId,
            'Назва не збігається. Регістр має бути точним. Надішліть /confirm і точну назву.',
          );
          return true;
        }
        try {
          await ctx.services.destructive.executeDirect({
            action: wait.action,
            householdId: wait.householdId,
            targets: [...wait.targets],
            confirmText: typed,
          });
          pending.delete(ctx.chatId);
          await send(ctx.chatId, 'Видалення підтверджено.');
        } catch {
          await send(
            ctx.chatId,
            'Не вдалося підтвердити. Перевірте назву й спробуйте /confirm ще раз.',
          );
        }
        return true;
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
