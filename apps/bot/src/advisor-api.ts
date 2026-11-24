// Фаза 9: HTTP API веб-порадника (Supabase Edge Function «advisor»). Запит іде з JWT користувача,
// тож усі інструменти порадника читають дані під його RLS (спільні + власні), а ключ OpenAI
// лишається на сервері. Збирається в supabase/functions/advisor/bundle.js (`build:edge`).
import { type AiProvider, askAdvisor } from '@crab/ai';
import { createFinanceServices } from '@crab/core';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { type Env, MissingEnvError, aiFromEnv } from './ai-env.js';
import { createSupabaseLlmCallStore } from './supabase-backend.js';

export interface AdvisorApiDeps {
  readonly url: string;
  readonly anonKey: string;
  readonly provider: AiProvider | null;
  /** Дозволений Origin для CORS ('*' — будь-який; авторизація — Bearer JWT, не cookie). */
  readonly allowedOrigin?: string;
  readonly log?: Pick<Console, 'error'>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAdvisorApi(deps: AdvisorApiDeps): (req: Request) => Promise<Response> {
  const origin = deps.allowedOrigin ?? '*';
  const log = deps.log ?? console;
  const cors = {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
    'access-control-allow-methods': 'POST, OPTIONS',
    vary: 'Origin',
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, 'content-type': 'application/json; charset=utf-8' },
    });

  return async (req) => {
    const path = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method === 'GET' && path.endsWith('/healthz'))
      return new Response('ok', { status: 200, headers: cors });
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
      const services = createFinanceServices(createSupabaseFinanceRepository(client));
      const household = (await services.households.list()).find((h) => h.id === householdId);
      if (!household) return json(403, { error: 'forbidden' });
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
        },
        question,
      );
      return json(200, turn);
    } catch (error) {
      log.error('advisor failed', error);
      return json(500, { error: 'internal' });
    }
  };
}

/** Edge Function: env від платформи (SUPABASE_URL, SUPABASE_ANON_KEY) + секрети OPENAI_*. */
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
      handler = createAdvisorApi({
        url,
        anonKey,
        provider: aiFromEnv(env),
        ...(allowedOrigin ? { allowedOrigin } : {}),
      });
    }
    return handler(req);
  };
}
