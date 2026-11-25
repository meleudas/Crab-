import type { OpsHealth } from './backend.js';
import type { Bot } from './bot.js';
import { evaluateHealth, healthResponse } from './health.js';
import { type Logger, correlationId, createLogger } from './observability.js';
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
  /** Фаза 10: структурований логер (JSON + Sentry); без нього — console. */
  readonly logger?: Logger;
  /** Для `/healthz?deep=1`: чи задано ключ OpenRouter, версія релізу. */
  readonly health?: { aiConfigured?: boolean; release?: string };
  /** Після глибокого health: синхронізація прапорця доставки листів. */
  readonly onHealth?: () => Promise<void>;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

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
  const root = options.logger ?? createLogger({ fields: { component: 'telegram-bot' } });
  return async (req: Request): Promise<Response> => {
    const started = Date.now();
    const log = root.child({ correlation_id: correlationId(req) });
    const res = await route(req, log);
    if (res.status >= 500 || !new URL(req.url).pathname.endsWith('/healthz'))
      log.info('request', {
        route: new URL(req.url).pathname.replace(/^.*\/(telegram\/webhook|notify|healthz)$/, '$1'),
        method: req.method,
        http_status: res.status,
        duration_ms: Date.now() - started,
      });
    await log.flush();
    return res;
  };

  async function route(req: Request, log: Logger): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (req.method === 'GET' && path.endsWith('/healthz')) {
      if (url.searchParams.get('deep') !== '1')
        return new Response('ok', { headers: { 'cache-control': 'no-store' } });
      if (options.onHealth) {
        try {
          await options.onHealth();
        } catch {
          // прапорець доставки листів не повинен валити health
        }
      }
      let facts: OpsHealth | Error;
      try {
        facts = await bot.backend.health();
      } catch (error) {
        log.error('health check failed', error, { route: 'healthz' });
        facts = error instanceof Error ? error : new Error(String(error));
      }
      return healthResponse(evaluateHealth(facts, options.health ?? {}));
    }
    if (req.method === 'POST' && path.endsWith('/notify')) {
      const header = req.headers.get('x-crab-notifier-secret');
      if (!options.notifierSecret || !header || !sameSecret(header, options.notifierSecret))
        return new Response(null, { status: 401 });
      const result = await bot.notifier.drain(20, { schedules: true });
      log.info('notify', { route: 'notify', jobs: result.jobs, sent: result.sent });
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
      log.error('webhook update failed', error, { update_id: update.update_id });
      return new Response(null, { status: 500 });
    }
    return json(200, {});
  }
}
