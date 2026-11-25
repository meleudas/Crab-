import { describe, expect, it } from 'vitest';
import { TelegramApiError, createTelegramApi } from './telegram.js';

function stubFetch(responses: unknown[]) {
  const calls: { url: string; body: unknown }[] = [];
  const impl: typeof fetch = (url, init) => {
    calls.push({ url: url as string, body: JSON.parse(init?.body as string) });
    return Promise.resolve(new Response(JSON.stringify(responses.shift())));
  };
  return { calls, impl };
}

describe('createTelegramApi', () => {
  it('POST /bot<token>/<method> з JSON і розбір result', async () => {
    const f = stubFetch([
      { ok: true, result: { message_id: 7 } },
      { ok: true, result: true },
    ]);
    const api = createTelegramApi('123:ABC', f.impl);
    expect(await api.sendMessage({ chat_id: 1, text: 'привіт' })).toEqual({ message_id: 7 });
    await api.setWebhook('https://example.test/telegram/webhook', 's3cret');
    expect(f.calls[0]).toEqual({
      url: 'https://api.telegram.org/bot123:ABC/sendMessage',
      body: { chat_id: 1, text: 'привіт' },
    });
    expect(f.calls[1]?.body).toMatchObject({
      secret_token: 's3cret',
      allowed_updates: ['message', 'callback_query'],
    });
  });

  it('помилка API → TelegramApiError; «not modified» при редагуванні ігнорується', async () => {
    const f = stubFetch([
      { ok: false, description: 'Bad Request: chat not found' },
      { ok: false, description: 'Bad Request: message is not modified' },
    ]);
    const api = createTelegramApi('t', f.impl);
    await expect(api.sendMessage({ chat_id: 1, text: 'x' })).rejects.toBeInstanceOf(
      TelegramApiError,
    );
    await expect(
      api.editMessageText({ chat_id: 1, message_id: 1, text: 'x' }),
    ).resolves.toBeUndefined();
  });
});
