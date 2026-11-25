// Монобанк: HTTP API Supabase Edge Function «monobank» (збирається в supabase/functions/monobank/bundle.js).
//
//   POST /connect     { householdId, token }        — JWT користувача; токен → Vault, картки → bank_accounts
//   POST /configure   { connectionId, mappings, months } — привʼязка карток, черга імпорту, реєстрація вебхука
//   POST /disconnect  { connectionId }               — зняти вебхук у моно, видалити токен
//   GET  /hook/<secret>                              — перевірка URL моно (строго 200)
//   POST /hook/<secret> { type: 'StatementItem', data } — нова операція (ідемпотентно)
//   POST /cron        (x-crab-cron-secret)           — крок імпорту історії (pg_cron щохвилини)
//   GET  /healthz
// Токен моно не повертається клієнту і не логується; у БД — лише у Vault.
import {
  MONOBANK_API,
  type MonoClientInfo,
  type MonoStatementItem,
  advanceStatementCursor,
  bankClientFromClientInfo,
  isStatementItem,
  looksLikeMonobankToken,
  nextStatementWindow,
  normalizeStatementItem,
  parseWebhookEvent,
} from '@crab/core';
import { createClient } from '@supabase/supabase-js';
import type { Env } from './ai-env.js';
import { type Logger, correlationId, createLogger, loggerFromEnv } from './observability.js';

export interface RpcError {
  readonly message: string;
  readonly code?: string;
  readonly hint?: string;
}
export interface RpcResult<T> {
  readonly data: T | null;
  readonly error: RpcError | null;
}

/** Доступ до Supabase (у тестах — фейк). */
export interface MonobankDb {
  /** id користувача за JWT або null. */
  userId(jwt: string): Promise<string | null>;
  userRpc<T>(jwt: string, fn: string, args: Record<string, unknown>): Promise<RpcResult<T>>;
  serviceRpc<T>(fn: string, args: Record<string, unknown>): Promise<RpcResult<T>>;
}

export interface MonobankApiDeps {
  readonly db: MonobankDb;
  /** Публічна адреса функції (для URL вебхука), напр. https://<ref>.supabase.co/functions/v1/monobank */
  readonly publicUrl: string;
  readonly cronSecret?: string;
  readonly allowedOrigin?: string;
  /** fetch до api.monobank.ua (тести підставляють мок). */
  readonly fetch?: typeof fetch;
  readonly monoBase?: string;
  readonly randomSecret?: () => string;
  /** Пауза між виписками одного токена, с (моно: 60; тести — 0). */
  readonly statementIntervalSec?: number;
  readonly log?: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOOK = /\/hook\/([A-Za-z0-9_-]{32,128})\/?$/;

interface ClaimRow {
  job_id: string;
  connection_id: string;
  account_external_id: string;
  from_at: string;
  cursor_at: string;
  token: string | null;
}

export function randomUrlSecret(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function statusFor(error: RpcError): number {
  if (error.code === '42501') return 403;
  if (error.code === 'P0002') return 404;
  if (error.code === '23505') return 409;
  return 400;
}

export function createMonobankApi(deps: MonobankApiDeps): (req: Request) => Promise<Response> {
  const origin = deps.allowedOrigin ?? '*';
  const root = deps.log ?? createLogger({ fields: { component: 'monobank' } });
  const doFetch = deps.fetch ?? fetch;
  const monoBase = (deps.monoBase ?? MONOBANK_API).replace(/\/$/, '');
  const publicUrl = deps.publicUrl.replace(/\/$/, '');
  const newSecret = deps.randomSecret ?? (() => randomUrlSecret());
  const cors = {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-expose-headers': 'retry-after, x-correlation-id',
    vary: 'Origin',
  };
  const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        ...cors,
        ...extra,
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'private, no-store',
      },
    });
  const rpcFail = (error: RpcError) =>
    json(statusFor(error), { error: error.message, ...(error.hint ? { hint: error.hint } : {}) });

  async function mono(
    path: string,
    token: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<{ status: number; body: unknown; retryAfter: number | null }> {
    const res = await doFetch(`${monoBase}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        'X-Token': token,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(20_000),
    });
    let body: unknown;
    const text = await res.text();
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    const ra = Number(res.headers.get('retry-after'));
    return { status: res.status, body, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null };
  }

  async function readJson(req: Request): Promise<Record<string, unknown> | null> {
    try {
      const body: unknown = await req.json();
      return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  async function registerWebhook(connectionId: string, log: Logger): Promise<'active' | 'error'> {
    const token = await deps.db.serviceRpc<string>('monobank_connection_token', {
      p_connection_id: connectionId,
    });
    if (token.error || !token.data) return 'error';
    const secret = newSecret();
    // хеш секрету має бути в БД до запиту: моно одразу перевіряє URL GET-запитом
    const saved = await deps.db.serviceRpc('monobank_set_webhook', {
      p_connection_id: connectionId,
      p_secret: secret,
      p_status: 'none',
    });
    if (saved.error) return 'error';
    let status: 'active' | 'error' = 'error';
    let detail: string | null = null;
    try {
      const res = await mono('/personal/webhook', token.data, {
        method: 'POST',
        body: { webHookUrl: `${publicUrl}/hook/${secret}` },
      });
      if (res.status >= 200 && res.status < 300) status = 'active';
      else detail = `monobank webhook HTTP ${String(res.status)}`;
    } catch {
      detail = 'monobank webhook request failed';
    }
    if (detail) log.warn('monobank webhook registration failed', { detail });
    await deps.db.serviceRpc('monobank_set_webhook', {
      p_connection_id: connectionId,
      p_secret: null,
      p_status: status,
      p_error: detail,
    });
    return status;
  }

  async function connect(jwt: string, body: Record<string, unknown>): Promise<Response> {
    const householdId = typeof body.householdId === 'string' ? body.householdId : '';
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!UUID.test(householdId)) return json(400, { error: 'bad_request' });
    if (!looksLikeMonobankToken(token))
      return json(400, { error: 'invalid_token', hint: 'bank_token_invalid' });
    const userId = await deps.db.userId(jwt);
    if (!userId) return json(401, { error: 'unauthorized' });

    let info: Awaited<ReturnType<typeof mono>>;
    try {
      info = await mono('/personal/client-info', token);
    } catch {
      return json(502, { error: 'monobank_unavailable', hint: 'bank_unavailable' });
    }
    if (info.status === 429)
      return json(
        429,
        { error: 'rate_limited', hint: 'bank_rate_limited' },
        { 'retry-after': '60' },
      );
    if (info.status === 401 || info.status === 403)
      return json(400, { error: 'invalid_token', hint: 'bank_token_invalid' });
    const client = info.body as MonoClientInfo | null;
    if (info.status !== 200 || !client || typeof client.clientId !== 'string')
      return json(502, { error: 'monobank_unavailable', hint: 'bank_unavailable' });

    const draft = bankClientFromClientInfo(client);
    const saved = await deps.db.serviceRpc<string>('monobank_upsert_connection', {
      p_user_id: userId,
      p_household_id: householdId,
      p_token: token,
      p_client: draft,
    });
    if (saved.error || !saved.data) return rpcFail(saved.error ?? { message: 'failed' });
    return json(200, { connectionId: saved.data, accounts: draft.accounts.length });
  }

  async function configure(jwt: string, body: Record<string, unknown>, log: Logger) {
    const connectionId = typeof body.connectionId === 'string' ? body.connectionId : '';
    const months = typeof body.months === 'number' ? body.months : 3;
    if (!UUID.test(connectionId) || !Array.isArray(body.mappings))
      return json(400, { error: 'bad_request' });
    const res = await deps.db.userRpc<{ enabled: number; jobs: number }>(
      jwt,
      'configure_bank_connection',
      { p_connection_id: connectionId, p_mappings: body.mappings, p_import_months: months },
    );
    if (res.error) return rpcFail(res.error);
    const webhook = await registerWebhook(connectionId, log);
    return json(200, { ...(res.data ?? {}), webhook });
  }

  async function disconnect(jwt: string, body: Record<string, unknown>, log: Logger) {
    const connectionId = typeof body.connectionId === 'string' ? body.connectionId : '';
    if (!UUID.test(connectionId)) return json(400, { error: 'bad_request' });
    const can = await deps.db.userRpc<boolean>(jwt, 'bank_can_manage', {
      p_connection_id: connectionId,
    });
    if (can.error) return rpcFail(can.error);
    if (can.data !== true) return json(403, { error: 'forbidden' });
    const token = await deps.db.serviceRpc<string>('monobank_connection_token', {
      p_connection_id: connectionId,
    });
    if (token.data) {
      try {
        const r = await mono('/personal/webhook', token.data, {
          method: 'POST',
          body: { webHookUrl: '' },
        });
        if (r.status >= 300) log.warn('monobank webhook removal failed', { http_status: r.status });
      } catch {
        log.warn('monobank webhook removal failed');
      }
    }
    const res = await deps.db.userRpc(jwt, 'disconnect_bank_connection', {
      p_connection_id: connectionId,
    });
    if (res.error) return rpcFail(res.error);
    return json(200, { ok: true });
  }

  async function importStep(job: ClaimRow, log: Logger): Promise<string> {
    const step = (args: Record<string, unknown>) =>
      deps.db.serviceRpc('monobank_import_step', { p_job_id: job.job_id, ...args });
    if (!job.token) {
      await step({
        p_items: [],
        p_cursor_at: job.cursor_at,
        p_done: false,
        p_error: 'token_missing',
      });
      return 'error';
    }
    const window = nextStatementWindow(job.from_at, job.cursor_at);
    let res: Awaited<ReturnType<typeof mono>>;
    try {
      res = await mono(
        `/personal/statement/${encodeURIComponent(job.account_external_id)}/${String(window.from)}/${String(window.to)}`,
        job.token,
      );
    } catch {
      await step({ p_items: [], p_cursor_at: job.cursor_at, p_done: false, p_error: 'network' });
      return 'error';
    }
    if (res.status === 429) {
      await step({
        p_items: [],
        p_cursor_at: job.cursor_at,
        p_done: false,
        p_error: 'rate_limited',
        p_retry_after_sec: res.retryAfter ?? 60,
      });
      return 'rate_limited';
    }
    if (res.status !== 200 || !Array.isArray(res.body)) {
      log.warn('monobank statement failed', { http_status: res.status });
      await step({
        p_items: [],
        p_cursor_at: job.cursor_at,
        p_done: false,
        p_error: `monobank HTTP ${String(res.status)}`,
      });
      return 'error';
    }
    const items: MonoStatementItem[] = (res.body as unknown[]).filter(isStatementItem);
    const next = advanceStatementCursor(window, job.from_at, items);
    const r = await step({
      p_items: items.map(normalizeStatementItem),
      p_cursor_at: next.cursorAt,
      p_done: next.done,
    });
    return r.error ? 'error' : 'ok';
  }

  async function cron(req: Request, log: Logger): Promise<Response> {
    const given = req.headers.get('x-crab-cron-secret') ?? '';
    if (!deps.cronSecret || !safeEqual(given, deps.cronSecret))
      return json(401, { error: 'unauthorized' });
    const claimed = await deps.db.serviceRpc<ClaimRow[]>('monobank_claim_imports', {
      p_limit: 5,
      p_interval_sec: deps.statementIntervalSec ?? 61,
    });
    if (claimed.error) return json(500, { error: 'claim_failed' });
    const results = await Promise.all((claimed.data ?? []).map((j) => importStep(j, log)));
    return json(200, { steps: results.length, results });
  }

  async function hook(req: Request, secret: string, log: Logger): Promise<Response> {
    // моно перевіряє адресу GET-запитом: відповідь має бути строго 200
    if (req.method === 'GET') return new Response('ok', { status: 200 });
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return new Response('ok', { status: 200 });
    }
    const event = parseWebhookEvent(body);
    if (!event) return new Response('ok', { status: 200 }); // інші типи подій ігноруємо
    const res = await deps.db.serviceRpc<{ status: string }>('monobank_webhook', {
      p_secret: secret,
      p_account: event.account,
      p_item: normalizeStatementItem(event.item),
    });
    if (res.error) {
      log.error('monobank webhook ingest failed', new Error(res.error.message));
      return new Response('retry', { status: 500 }); // моно повторить через 60 і 600 с
    }
    if (res.data?.status === 'unknown_hook') return new Response('not found', { status: 404 });
    return new Response('ok', { status: 200 });
  }

  async function route(req: Request, log: Logger): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const hookMatch = HOOK.exec(path);
    if (hookMatch?.[1]) return hook(req, hookMatch[1], log);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method === 'GET' && path.endsWith('/healthz'))
      return new Response('ok', { status: 200, headers: { ...cors, 'cache-control': 'no-store' } });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
    if (path.endsWith('/cron')) return cron(req, log);

    const jwt = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!jwt) return json(401, { error: 'unauthorized' });
    const body = await readJson(req);
    if (!body) return json(400, { error: 'bad_json' });
    if (path.endsWith('/connect')) return connect(jwt, body);
    if (path.endsWith('/configure')) return configure(jwt, body, log);
    if (path.endsWith('/disconnect')) return disconnect(jwt, body, log);
    return json(404, { error: 'not_found' });
  }

  return async (req) => {
    const id = correlationId(req);
    const log = root.child({ correlation_id: id });
    let res: Response;
    try {
      res = await route(req, log);
    } catch (err) {
      log.error('monobank handler failed', err);
      res = json(500, { error: 'internal' });
    }
    res.headers.set('x-correlation-id', id);
    await log.flush();
    return res;
  };
}

/** Supabase-js реалізація MonobankDb. */
export function createSupabaseMonobankDb(
  url: string,
  anonKey: string,
  serviceKey: string,
): MonobankDb {
  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const asUser = (jwt: string) =>
    createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
  const wrap = async <T>(
    p: PromiseLike<{ data: unknown; error: unknown }>,
  ): Promise<RpcResult<T>> => {
    const { data, error } = await p;
    if (error) {
      const e = error as { message?: string; code?: string; hint?: string };
      return {
        data: null,
        error: {
          message: e.message ?? 'rpc failed',
          ...(e.code ? { code: e.code } : {}),
          ...(e.hint ? { hint: e.hint } : {}),
        },
      };
    }
    return { data: data as T, error: null };
  };
  return {
    async userId(jwt) {
      const { data, error } = await asUser(jwt).auth.getUser(jwt);
      return error ? null : data.user.id;
    },
    userRpc: (jwt, fn, args) => wrap(asUser(jwt).rpc(fn, args)),
    serviceRpc: (fn, args) => wrap(admin.rpc(fn, args)),
  };
}

export function createMonobankEdgeHandler(env: Env): (req: Request) => Promise<Response> {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  return async (req) => {
    if (!handler) {
      const url = env('SUPABASE_URL');
      const anonKey = env('SUPABASE_ANON_KEY');
      const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!url || !anonKey || !serviceKey) {
        // healthz і перевірка URL вебхука не потребують БД
        const path = new URL(req.url).pathname;
        if (req.method === 'GET' && (path.endsWith('/healthz') || HOOK.test(path)))
          return new Response('ok', { status: 200 });
        return new Response('misconfigured', { status: 500 });
      }
      const allowedOrigin = env('CRAB_WEB_ORIGIN');
      const cronSecret = env('MONOBANK_CRON_SECRET');
      handler = createMonobankApi({
        db: createSupabaseMonobankDb(url, anonKey, serviceKey),
        publicUrl: env('MONOBANK_PUBLIC_URL') ?? `${url.replace(/\/$/, '')}/functions/v1/monobank`,
        log: loggerFromEnv(env, 'monobank'),
        ...(allowedOrigin ? { allowedOrigin } : {}),
        ...(cronSecret ? { cronSecret } : {}),
      });
    }
    return handler(req);
  };
}
