import type { Bot } from './bot.js';
import type { TgUpdate } from './telegram.js';

const MAX_BODY = 1_000_000;

/** Порівняння секретів за сталий час (без node:crypto — працює і в Deno). */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export interface WebhookOptions {
  /** Секрет вебхука Telegram (заголовок X-Telegram-Bot-Api-Secret-Token). */
  readonly secret: string;
  /** Секрет для «розбуди нотифікатор» (cron → POST …/notify, заголовок X-Crab-Notifier-Secret). */
  readonly notifierSecret?: string;
  readonly logger?: { error(message: string, error: unknown): void };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * Обробник на Web API (Request → Response): той самий код у Supabase Edge Function (Deno)
 * і в локальному Node-сервері. Шляхи порівнюються за суфіксом, бо Edge Function отримує
 * `/telegram-bot/telegram/webhook`, а Node — `/telegram/webhook`.
 *
 * - `POST …/telegram/webhook` — апдейт Telegram; повтор того самого update_id відсікає bot_claim_update.
 * - `POST …/notify` — розклад платежів/дайджестів і черга сповіщень (викликає pg_cron через pg_net).
 * - `GET …/healthz`.
 */
export function createRequestHandler(bot: Bot, options: WebhookOptions) {
  const log = options.logger ?? {
    error: (m: string, e: unknown) => {
      console.error(m, e);
    },
  };
  return async (req: Request): Promise<Response> => {
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    if (req.method === 'GET' && path.endsWith('/healthz')) return new Response('ok');
    if (req.method === 'POST' && path.endsWith('/notify')) {
      const header = req.headers.get('x-crab-notifier-secret');
      if (!options.notifierSecret || !header || !sameSecret(header, options.notifierSecret))
        return new Response(null, { status: 401 });
      const result = await bot.notifier.drain(20, { schedules: true });
      return json(200, result);
    }
    if (req.method !== 'POST' || !path.endsWith('/telegram/webhook'))
      return new Response(null, { status: 404 });
    const header = req.headers.get('x-telegram-bot-api-secret-token');
    if (!header || !sameSecret(header, options.secret)) return new Response(null, { status: 401 });
    let update: TgUpdate;
    try {
      const body = await req.text();
      if (body.length > MAX_BODY) throw new Error('body too large');
      update = JSON.parse(body) as TgUpdate;
      if (typeof update.update_id !== 'number') throw new Error('no update_id');
    } catch {
      return new Response(null, { status: 400 });
    }
    try {
      await bot.handleUpdate(update);
    } catch (error) {
      // handleUpdate сам звільняє апдейт для повтору; 500 → Telegram повторить доставку
      log.error('webhook update failed', error);
      return new Response(null, { status: 500 });
    }
    return json(200, {});
  };
}
