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
  /** Голосове повідомлення (OGG/Opus). */
  readonly voice?: TgVoice;
  /** Аудіо-файл (теж розпізнаємо як голос). */
  readonly audio?: TgVoice;
  readonly photo?: readonly {
    readonly file_id: string;
    readonly file_size?: number;
    readonly width?: number;
    readonly height?: number;
  }[];
  readonly caption?: string;
  /** Кнопки повідомлення (приходять у callback_query.message). */
  readonly reply_markup?: InlineKeyboard;
}

export interface TgVoice {
  readonly file_id: string;
  readonly duration: number;
  readonly mime_type?: string;
  readonly file_size?: number;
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
  /** «друкує…» — поки працює AI. */
  sendChatAction(params: { chat_id: number; action: 'typing' }): Promise<void>;
  /** Шлях файлу на серверах Telegram (для голосових). */
  getFile(fileId: string): Promise<{ file_path: string; file_size?: number }>;
  downloadFile(filePath: string, maxBytes: number): Promise<Uint8Array>;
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
    async sendChatAction(p) {
      await call('sendChatAction', p);
    },
    getFile: (fileId) =>
      call<{ file_path: string; file_size?: number }>('getFile', { file_id: fileId }),
    async downloadFile(filePath, maxBytes) {
      const res = await fetchImpl(`https://api.telegram.org/file/bot${token}/${filePath}`);
      if (!res.ok) throw new TelegramApiError('downloadFile', `HTTP ${String(res.status)}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) throw new TelegramApiError('downloadFile', 'file too large');
      return buf;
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
  /** Файли «на серверах Telegram»: file_id → байти. */
  readonly files: Map<string, Uint8Array>;
  readonly actions: { chatId: number; action: string }[];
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
  const files = new Map<string, Uint8Array>();
  const actions: { chatId: number; action: string }[] = [];
  return {
    messages,
    files,
    actions,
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
    sendChatAction(p) {
      actions.push({ chatId: p.chat_id, action: p.action });
      return Promise.resolve();
    },
    getFile(fileId) {
      const f = files.get(fileId);
      if (!f) return Promise.reject(new TelegramApiError('getFile', 'file not found'));
      return Promise.resolve({ file_path: `voice/${fileId}.oga`, file_size: f.byteLength });
    },
    downloadFile(filePath, maxBytes) {
      const id = /^voice\/(.+)\.oga$/.exec(filePath)?.[1] ?? '';
      const f = files.get(id);
      if (!f) return Promise.reject(new TelegramApiError('downloadFile', 'not found'));
      if (f.byteLength > maxBytes)
        return Promise.reject(new TelegramApiError('downloadFile', 'file too large'));
      return Promise.resolve(f);
    },
  };
}
