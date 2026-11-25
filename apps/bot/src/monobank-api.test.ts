import { describe, expect, it } from 'vitest';
import { type MonobankDb, type RpcResult, createMonobankApi } from './monobank-api.js';
import { createLogger } from './observability.js';

const TOKEN = 'uTestTokenNotReal_0123456789abcdefghijklmnop';
const HID = '11111111-1111-4111-8111-111111111111';
const CONN = '22222222-2222-4222-8222-222222222222';

function fakeDb(overrides: Record<string, unknown> = {}) {
  const calls: { fn: string; args: Record<string, unknown>; jwt?: string }[] = [];
  const result = <T>(fn: string): RpcResult<T> => ({
    data: (fn in overrides ? overrides[fn] : null) as T | null,
    error: null,
  });
  const db: MonobankDb = {
    userId: (jwt) => Promise.resolve(jwt === 'good.jwt' ? 'user-1' : null),
    userRpc: <T>(jwt: string, fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args, jwt });
      return Promise.resolve(result<T>(fn));
    },
    serviceRpc: <T>(fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve(result<T>(fn));
    },
  };
  return { db, calls };
}

function monoMock(routes: Record<string, () => Response>) {
  const seen: { path: string; token: string | null; body: unknown }[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const body: unknown = init?.body ? JSON.parse(init.body as string) : undefined;
    seen.push({ path: u.pathname, token: new Headers(init?.headers).get('x-token'), body });
    const key = Object.keys(routes).find((k) => u.pathname.startsWith(k));
    return Promise.resolve(
      key
        ? (routes[key]?.() ?? new Response('', { status: 404 }))
        : new Response('', { status: 404 }),
    );
  }) as typeof fetch;
  return { fetchFn, seen };
}

const base = 'http://edge/functions/v1/monobank';
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: 'Bearer good.jwt', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const quiet = createLogger({ sink: () => undefined });

describe('Edge Function monobank (мок API моно)', () => {
  it('connect: формат токена, 403 моно → invalid_token, 429 → 429, успіх → upsert без повернення токена', async () => {
    const { db, calls } = fakeDb({ monobank_upsert_connection: CONN });
    let status = 200;
    const mono = monoMock({
      '/personal/client-info': () =>
        status === 200
          ? Response.json({
              clientId: 'c1',
              name: 'Іван',
              accounts: [{ id: 'a1', balance: 100, currencyCode: 980 }],
            })
          : new Response('{}', { status }),
    });
    const api = createMonobankApi({ db, publicUrl: base, fetch: mono.fetchFn, log: quiet });

    expect((await api(post('/connect', { householdId: HID, token: 'bad token' }))).status).toBe(
      400,
    );
    expect(mono.seen).toHaveLength(0);
    status = 403;
    const invalid = await api(post('/connect', { householdId: HID, token: TOKEN }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ hint: 'bank_token_invalid' });
    status = 429;
    const limited = await api(post('/connect', { householdId: HID, token: TOKEN }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    status = 200;
    const ok = await api(post('/connect', { householdId: HID, token: TOKEN }));
    expect(ok.status).toBe(200);
    const text = await ok.text();
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toEqual({ connectionId: CONN, accounts: 1 });
    expect(mono.seen.at(-1)?.token).toBe(TOKEN);
    const upsert = calls.find((c) => c.fn === 'monobank_upsert_connection');
    expect(upsert?.args).toMatchObject({
      p_user_id: 'user-1',
      p_household_id: HID,
      p_token: TOKEN,
    });
    expect(
      await api(
        post('/connect', { householdId: HID, token: TOKEN }, { authorization: 'Bearer bad' }),
      ),
    ).toHaveProperty('status', 401);
  });

  it('configure: налаштування під JWT, секрет вебхука зберігається до реєстрації в моно', async () => {
    const { db, calls } = fakeDb({
      configure_bank_connection: { enabled: 1, jobs: 1 },
      monobank_connection_token: TOKEN,
    });
    const mono = monoMock({ '/personal/webhook': () => new Response('', { status: 200 }) });
    const api = createMonobankApi({
      db,
      publicUrl: base,
      fetch: mono.fetchFn,
      randomSecret: () => 's'.repeat(43),
      log: quiet,
    });
    const res = await api(post('/configure', { connectionId: CONN, months: 3, mappings: [] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: 1, jobs: 1, webhook: 'active' });
    expect(calls.map((c) => c.fn)).toEqual([
      'configure_bank_connection',
      'monobank_connection_token',
      'monobank_set_webhook',
      'monobank_set_webhook',
    ]);
    expect(calls[0]?.jwt).toBe('good.jwt');
    expect(calls[2]?.args).toMatchObject({ p_secret: 's'.repeat(43), p_status: 'none' });
    expect(calls[3]?.args).toMatchObject({ p_secret: null, p_status: 'active' });
    expect(mono.seen[0]?.body).toEqual({ webHookUrl: `${base}/hook/${'s'.repeat(43)}` });
  });

  it('cron: секрет обовʼязковий; 429 моно відкладає крок; 200 → нормалізовані операції', async () => {
    const claim = [
      {
        job_id: 'j1',
        connection_id: CONN,
        account_external_id: 'a1',
        from_at: '2026-10-01T00:00:00Z',
        cursor_at: '2026-11-01T00:00:00Z',
        token: TOKEN,
      },
    ];
    let status = 429;
    const { db, calls } = fakeDb({ monobank_claim_imports: claim });
    const mono = monoMock({
      '/personal/statement/': () =>
        status === 200
          ? Response.json([
              { id: 'x1', time: 1761900000, amount: -5000, mcc: 5411, description: 'АТБ' },
            ])
          : new Response('{}', { status, headers: { 'retry-after': '90' } }),
    });
    const api = createMonobankApi({
      db,
      publicUrl: base,
      fetch: mono.fetchFn,
      cronSecret: 'cron',
      log: quiet,
    });
    expect((await api(post('/cron', {}, { 'x-crab-cron-secret': 'nope' }))).status).toBe(401);
    expect((await api(post('/cron', {}, { 'x-crab-cron-secret': 'cron' }))).status).toBe(200);
    expect(calls.find((c) => c.fn === 'monobank_import_step')?.args).toMatchObject({
      p_job_id: 'j1',
      p_error: 'rate_limited',
      p_retry_after_sec: 90,
    });
    const to = Date.parse('2026-11-01T00:00:00Z') / 1000;
    const from = Date.parse('2026-10-01T00:00:00Z') / 1000;
    expect(mono.seen[0]?.path).toBe(`/personal/statement/a1/${String(from)}/${String(to)}`);
    status = 200;
    calls.length = 0;
    await api(post('/cron', {}, { 'x-crab-cron-secret': 'cron' }));
    const step = calls.find((c) => c.fn === 'monobank_import_step');
    expect(step?.args).toMatchObject({ p_done: true, p_cursor_at: '2026-10-01T00:00:00.000Z' });
    expect(step?.args.p_items).toEqual([
      expect.objectContaining({ id: 'x1', amount: -5000, category_path: ['Їжа', 'Продукти'] }),
    ]);
  });

  it('вебхук: GET → 200; невідомий секрет → 404; помилка БД → 500 (моно повторить); інші події → 200', async () => {
    const hook = `${base}/hook/${'h'.repeat(43)}`;
    const event = {
      type: 'StatementItem',
      data: { account: 'a1', statementItem: { id: 'w1', time: 1761900000, amount: -100 } },
    };
    const { db } = fakeDb({ monobank_webhook: { status: 'ok' } });
    const api = createMonobankApi({ db, publicUrl: base, log: quiet });
    expect((await api(new Request(hook))).status).toBe(200);
    expect(
      (await api(new Request(hook, { method: 'POST', body: JSON.stringify(event) }))).status,
    ).toBe(200);
    expect(
      (await api(new Request(hook, { method: 'POST', body: '{"type":"Other"}' }))).status,
    ).toBe(200);

    const unknown = createMonobankApi({
      db: fakeDb({ monobank_webhook: { status: 'unknown_hook' } }).db,
      publicUrl: base,
      log: quiet,
    });
    expect(
      (await unknown(new Request(hook, { method: 'POST', body: JSON.stringify(event) }))).status,
    ).toBe(404);

    const broken: MonobankDb = {
      ...db,
      serviceRpc: () => Promise.resolve({ data: null, error: { message: 'db down' } }),
    };
    const failing = createMonobankApi({ db: broken, publicUrl: base, log: quiet });
    expect(
      (await failing(new Request(hook, { method: 'POST', body: JSON.stringify(event) }))).status,
    ).toBe(500);
  });
});
