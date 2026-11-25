// Фаза 9: HTTP API веб-порадника (Supabase Edge Function «advisor»). Запит іде з JWT користувача,
// тож усі інструменти порадника читають дані під його RLS (спільні + власні), а ключ OpenRouter
// лишається на сервері. Збирається в supabase/functions/advisor/bundle.js (`build:edge`).
import { type AiProvider, askAdvisor } from '@crab/ai';
import { TtlCache, createFinanceServices, withLookupCache } from '@crab/core';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { type Env, MissingEnvError, aiFromEnv } from './ai-env.js';
import { type HealthCheck, healthResponse } from './health.js';
import { onAiInjection } from './ai-security.js';
import { type Logger, correlationId, createLogger, loggerFromEnv } from './observability.js';
import { createSupabaseLlmCallStore } from './supabase-backend.js';

export interface AdvisorApiDeps {
  readonly url: string;
  readonly anonKey: string;
  readonly provider: AiProvider | null;
  /** Дозволений Origin для CORS ('*' — будь-який; авторизація — Bearer JWT, не cookie). */
  readonly allowedOrigin?: string;
  /** Фаза 10: структурований логер (JSON + Sentry); без нього — console. */
  readonly log?: Logger;
  readonly release?: string;
  /** Для глибокої перевірки (тести підставляють свій). */
  readonly fetch?: typeof fetch;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Кеш довідників на час життя isolate (категорії, settings, household). */
const advisorLookups = new TtlCache({ max: 500 });

export function createAdvisorApi(deps: AdvisorApiDeps): (req: Request) => Promise<Response> {
  const origin = deps.allowedOrigin ?? '*';
  const root = deps.log ?? createLogger({ fields: { component: 'advisor' } });
  const doFetch = deps.fetch ?? fetch;
  const cors = {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
    'access-control-allow-methods': 'POST, OPTIONS',
    // фаза 10: браузер має бачити, коли повторити (429) і id запиту для звернення в підтримку
    'access-control-expose-headers': 'retry-after, x-correlation-id',
    vary: 'Origin',
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        ...cors,
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'private, no-store',
      },
    });

  /** Фаза 10: `?deep=1` — Supabase Auth відповідає, ключ OpenRouter задано. */
  async function deepHealth(): Promise<Response> {
    const checks: Record<string, HealthCheck> = {};
    try {
      const r = await doFetch(`${deps.url.replace(/\/$/, '')}/auth/v1/health`, {
        headers: { apikey: deps.anonKey },
        signal: AbortSignal.timeout(5_000),
      });
      await r.body?.cancel();
      checks.supabase = r.ok
        ? { status: 'ok', detail: 'Auth відповідає' }
        : { status: 'fail', detail: `Auth ${String(r.status)}` };
    } catch {
      checks.supabase = { status: 'fail', detail: 'Supabase недоступний' };
    }
    checks.ai = deps.provider
      ? { status: 'ok', detail: 'ключ OpenRouter задано' }
      : { status: 'warn', detail: 'OPENROUTER_API_KEY не задано — порадник вимкнено' };
    const statuses = Object.values(checks).map((c) => c.status);
    return healthResponse(
      {
        status: statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'degraded' : 'ok',
        checks,
        at: new Date().toISOString(),
        ...(deps.release ? { release: deps.release } : {}),
      },
      cors,
    );
  }

  return async (req) => {
    const id = correlationId(req);
    const log = root.child({ correlation_id: id });
    const res = await route(req, log);
    res.headers.set('x-correlation-id', id);
    if (res.status >= 500) log.warn('advisor response', { http_status: res.status });
    await log.flush();
    return res;
  };

  async function route(req: Request, log: Logger): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method === 'GET' && path.endsWith('/healthz'))
      return url.searchParams.get('deep') === '1'
        ? deepHealth()
        : new Response('ok', {
            status: 200,
            headers: { ...cors, 'cache-control': 'no-store' },
          });
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

    const jwt = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!jwt) return json(401, { error: 'unauthorized' });
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json(400, { error: 'bad_json' });
    }
    const b = (body ?? {}) as { householdId?: unknown; question?: unknown };
    const householdId = typeof b.householdId === 'string' ? b.householdId : '';
    const question = typeof b.question === 'string' ? b.question.trim() : '';
    if (!UUID.test(householdId) || question === '' || question.length > 1000)
      return json(400, { error: 'bad_request' });

    try {
      const client: CrabSupabaseClient = createClient(deps.url, deps.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${jwt}` } },
      });
      const user = await client.auth.getUser(jwt);
      if (user.error) return json(401, { error: 'unauthorized' });
      const services = createFinanceServices(
        withLookupCache(createSupabaseFinanceRepository(client), {
          cache: advisorLookups,
          userId: user.data.user.id,
        }),
      );
      const household = (await services.households.list()).find((h) => h.id === householdId);
      if (!household) return json(403, { error: 'forbidden' });
      // Фаза 10 (рішення 64): питання порадника — AI-запит у спільному ліміті частоти household.
      if (deps.provider) {
        const rate = await services.households.consumeRate(household.id, 'ai');
        if (!rate.allowed) {
          log.info('advisor rate limited', {
            household_id: household.id,
            retry_after_sec: rate.retryAfterSec,
          });
          return new Response(
            JSON.stringify({ error: 'rate_limited', retryAfterSec: rate.retryAfterSec }),
            {
              status: 429,
              headers: {
                ...cors,
                'content-type': 'application/json; charset=utf-8',
                'retry-after': String(rate.retryAfterSec),
              },
            },
          );
        }
      }
      const calls = createSupabaseLlmCallStore(client);
      const turn = await askAdvisor(
        {
          provider: deps.provider,
          services,
          household,
          channel: 'web',
          recordCalls: async (c) => {
            await calls.record(household.id, c);
          },
          onError: (m, e) => {
            log.error(m, e);
          },
          onSecurity: onAiInjection(log),
        },
        question,
      );
      return json(200, turn);
    } catch (error) {
      log.error('advisor failed', error, { route: 'advisor' });
      return json(500, { error: 'internal' });
    }
  }
}

/** Edge Function: env від платформи (SUPABASE_URL, SUPABASE_ANON_KEY) + секрети OPENROUTER_* / AI_*. */
export function createAdvisorEdgeHandler(env: Env): (req: Request) => Promise<Response> {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  return async (req) => {
    if (!handler) {
      const url = env('SUPABASE_URL');
      const anonKey = env('SUPABASE_ANON_KEY');
      if (!url || !anonKey) {
        const variable = url ? 'SUPABASE_ANON_KEY' : 'SUPABASE_URL';
        console.error(new MissingEnvError(variable).message);
        return new Response(`misconfigured: ${variable}`, { status: 500 });
      }
      const allowedOrigin = env('CRAB_WEB_ORIGIN');
      const release = env('CRAB_RELEASE');
      const log = loggerFromEnv(env, 'advisor');
      handler = createAdvisorApi({
        url,
        anonKey,
        provider: aiFromEnv(env, log),
        log,
        ...(allowedOrigin ? { allowedOrigin } : {}),
        ...(release ? { release } : {}),
      });
    }
    return handler(req);
  };
}
