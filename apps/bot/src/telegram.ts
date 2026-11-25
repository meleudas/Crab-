/** Мінімальна підмножина Telegram Bot API, яку використовує бот (без фреймворків). */

export interface TgUser {
  readonly id: number;
  readonly username?: string;
  readonly first_name?: string;
}

export interface TgChat {
  readonly id: number;
  readonly type: string;
}

export interface TgMessage {
  readonly message_id: number;
  readonly date: number; // unix-секунди
  readonly chat: TgChat;
  readonly from?: TgUser;
  readonly text?: string;
}

export interface TgCallbackQuery {
  readonly id: string;
  readonly from: TgUser;
  readonly message?: TgMessage;
  readonly data?: string;
}

export interface TgUpdate {
  readonly update_id: number;
  readonly message?: TgMessage;
  readonly callback_query?: TgCallbackQuery;
}

export interface InlineButton {
  readonly text: string;
  readonly callback_data: string;
}

export interface InlineKeyboard {
  readonly inline_keyboard: readonly (readonly InlineButton[])[];
}

export interface SendMessageParams {
  readonly chat_id: number;
  readonly text: string;
  readonly reply_markup?: InlineKeyboard;
}

export interface EditMessageParams extends SendMessageParams {
  readonly message_id: number;
}

export interface TelegramApi {
  sendMessage(params: SendMessageParams): Promise<{ message_id: number }>;
  editMessageText(params: EditMessageParams): Promise<void>;
  answerCallbackQuery(params: { callback_query_id: string; text?: string }): Promise<void>;
}

export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    readonly description: string,
  ) {
    super(`Telegram ${method}: ${description}`);
  }
}

/** Реальний клієнт: POST https://api.telegram.org/bot<token>/<method>. */
export function createTelegramApi(
  token: string,
  fetchImpl: typeof fetch = fetch,
): TelegramApi & {
  getUpdates(offset: number, timeoutSec: number): Promise<TgUpdate[]>;
  setWebhook(url: string, secretToken: string): Promise<void>;
  deleteWebhook(): Promise<void>;
} {
  async function call<T>(method: string, body: unknown): Promise<T> {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!json.ok || json.result === undefined) {
      throw new TelegramApiError(method, json.description ?? `HTTP ${String(res.status)}`);
    }
    return json.result;
  }
  return {
    sendMessage: (p) => call<{ message_id: number }>('sendMessage', p),
    async editMessageText(p) {
      try {
        await call('editMessageText', p);
      } catch (error) {
        // повторне натискання тієї ж кнопки — не помилка
        if (error instanceof TelegramApiError && error.description.includes('not modified')) return;
        throw error;
      }
    },
    async answerCallbackQuery(p) {
      await call('answerCallbackQuery', p);
    },
    getUpdates: (offset, timeoutSec) =>
      call<TgUpdate[]>('getUpdates', {
        offset,
        timeout: timeoutSec,
        allowed_updates: ['message', 'callback_query'],
      }),
    async setWebhook(url, secretToken) {
      await call('setWebhook', {
        url,
        secret_token: secretToken,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      });
    },
    async deleteWebhook() {
      await call('deleteWebhook', {});
    },
  };
}

/** Тестовий двійник: пам'ятає всі повідомлення і їхній поточний стан. */
export interface FakeMessage {
  chatId: number;
  messageId: number;
  text: string;
  keyboard: InlineKeyboard | undefined;
}

export function createFakeTelegram(): TelegramApi & {
  readonly messages: FakeMessage[];
  readonly answers: { id: string; text: string | undefined }[];
  readonly log: {
    kind: 'send' | 'edit';
    chatId: number;
    messageId: number;
    text: string;
    keyboard: InlineKeyboard | undefined;
  }[];
  last(chatId: number): FakeMessage | undefined;
} {
  const messages: FakeMessage[] = [];
  const answers: { id: string; text: string | undefined }[] = [];
  const log: {
    kind: 'send' | 'edit';
    chatId: number;
    messageId: number;
    text: string;
    keyboard: InlineKeyboard | undefined;
  }[] = [];
  let seq = 1000;
  return {
    messages,
    answers,
    log,
    last: (chatId) => messages.filter((m) => m.chatId === chatId).at(-1),
    sendMessage(p) {
      const m: FakeMessage = {
        chatId: p.chat_id,
        messageId: ++seq,
        text: p.text,
        keyboard: p.reply_markup,
      };
      messages.push(m);
      log.push({
        kind: 'send',
        chatId: m.chatId,
        messageId: m.messageId,
        text: m.text,
        keyboard: m.keyboard,
      });
      return Promise.resolve({ message_id: m.messageId });
    },
    editMessageText(p) {
      const m = messages.find((x) => x.chatId === p.chat_id && x.messageId === p.message_id);
      if (!m)
        return Promise.reject(new TelegramApiError('editMessageText', 'message to edit not found'));
      m.text = p.text;
      m.keyboard = p.reply_markup;
      log.push({
        kind: 'edit',
        chatId: m.chatId,
        messageId: m.messageId,
        text: m.text,
        keyboard: m.keyboard,
      });
      return Promise.resolve();
    },
    answerCallbackQuery(p) {
      answers.push({ id: p.callback_query_id, text: p.text });
      return Promise.resolve();
    },
  };
}
