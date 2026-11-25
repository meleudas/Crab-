/**
 * Монобанк проти локального Supabase: підключення (токен → Vault), привʼязка карток, перевірка URL
 * вебхука, імпорт історії через /cron (мок API моно), MCC-категорії, перекази між своїми картками,
 * можливі дублі, ідемпотентність вебхука, відключення. Реальний токен не потрібен.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY.
 */
import { randomUUID } from 'node:crypto';
import { createFinanceServices } from '@crab/core';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createMonobankApi, createSupabaseMonobankDb } from './monobank-api.js';
import { createLogger } from './observability.js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = Boolean(url && anonKey && serviceKey);

const TOKEN = 'uTestTokenNotReal_0123456789abcdefghijklmnop';
const CRON = 'cron-secret-integration';

async function newUser(admin: CrabSupabaseClient, prefix: string) {
  const email = `${prefix}-${randomUUID()}@example.test`;
  const password = `pw-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  const web: CrabSupabaseClient = createClient(url ?? '', anonKey ?? '', {
    auth: { persistSession: false },
  });
  const signed = await web.auth.signInWithPassword({ email, password });
  if (signed.error) throw signed.error;
  return { web, jwt: signed.data.session.access_token, id: signed.data.user.id };
}

describe.skipIf(!enabled)('Монобанк (інтеграція)', () => {
  it('connect → configure → імпорт → вебхук → дублі → відключення', async () => {
    if (!url || !anonKey || !serviceKey) throw new Error('env');
    const admin: CrabSupabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });
    const owner = await newUser(admin, 'mono-owner');
    const stranger = await newUser(admin, 'mono-stranger');
    const svc = createFinanceServices(createSupabaseFinanceRepository(owner.web));
    const hid = await svc.households.create({ name: 'Моно тест', displayName: 'Власник' });
    const card = await svc.accounts.create({
      householdId: hid,
      name: 'Картка',
      type: 'card',
      currency: 'UAH',
    });

    const now = Math.floor(Date.now() / 1000);
    const day = 86_400;
    // вручну внесена витрата, яка потім прийде з банку (можливий дубль)
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '125,50',
      occurredAt: new Date((now - 3 * day) * 1000).toISOString(),
      merchant: 'Кава вручну',
    });

    const statements: Record<
      string,
      {
        id: string;
        time: number;
        amount: number;
        mcc?: number;
        description?: string;
        balance?: number;
        currencyCode?: number;
        operationAmount?: number;
      }[]
    > = {
      black: [
        {
          id: 'b-silpo',
          time: now - 5 * day,
          amount: -45_000,
          mcc: 5411,
          description: 'Сільпо',
          balance: 1_000_000,
        },
        {
          id: 'b-coffee',
          time: now - 3 * day + 3600,
          amount: -12_550,
          mcc: 5814,
          description: 'Aroma Kava',
          balance: 987_450,
        },
        {
          id: 'b-to-white',
          time: now - 2 * day,
          amount: -100_000,
          mcc: 4829,
          description: 'На білу картку',
          balance: 887_450,
        },
        {
          id: 'b-to-jar',
          time: now - day,
          amount: -50_000,
          mcc: 4829,
          description: 'На банку',
          balance: 837_450,
        },
        {
          id: 'b-salary',
          time: now - 10 * day,
          amount: 2_000_000,
          mcc: 4829,
          description: 'Зарплата',
          balance: 1_045_000,
        },
      ],
      white: [
        {
          id: 'w-from-black',
          time: now - 2 * day + 20,
          amount: 100_000,
          mcc: 4829,
          description: 'З чорної картки',
          balance: 300_000,
        },
        {
          id: 'w-taxi',
          time: now - 4 * day,
          amount: -20_000,
          mcc: 4121,
          description: 'Uklon',
          balance: 200_000,
        },
      ],
      jar: [
        {
          id: 'j-topup',
          time: now - day + 30,
          amount: 50_000,
          mcc: 4829,
          description: 'Поповнення',
          balance: 550_000,
        },
      ],
    };
    const monoCalls: { path: string; body?: unknown }[] = [];
    let api: (req: Request) => Promise<Response> = () => Promise.reject(new Error('not ready'));
    const monoFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const headers = new Headers(init?.headers);
      if (headers.get('x-token') !== TOKEN)
        return new Response('{"errorDescription":"Unknown token"}', { status: 403 });
      const body = init?.body ? (JSON.parse(init.body as string) as unknown) : undefined;
      monoCalls.push({ path: u.pathname, ...(body === undefined ? {} : { body }) });
      if (u.pathname === '/personal/client-info') {
        return Response.json({
          clientId: `client-${hid.slice(0, 8)}`,
          name: 'Тест Тестович',
          accounts: [
            {
              id: 'black',
              balance: 837_450,
              currencyCode: 980,
              type: 'black',
              maskedPan: ['537541******1111'],
            },
            {
              id: 'white',
              balance: 300_000,
              currencyCode: 980,
              type: 'white',
              maskedPan: ['444111******2222'],
            },
            { id: 'gbp', balance: 100, currencyCode: 826, type: 'black', maskedPan: [] },
          ],
          jars: [
            { id: 'jar', title: 'Відпустка', currencyCode: 980, balance: 550_000, goal: 1_000_000 },
          ],
        });
      }
      if (u.pathname === '/personal/webhook') {
        const hook = (body as { webHookUrl: string }).webHookUrl;
        if (hook) {
          // моно перевіряє адресу GET-запитом і чекає строго 200
          const check = await api(new Request(hook));
          if (check.status !== 200) return new Response('bad url', { status: 400 });
        }
        return new Response('ok', { status: 200 });
      }
      const m = /^\/personal\/statement\/([^/]+)\/(\d+)\/(\d+)$/.exec(u.pathname);
      if (m) {
        const [, acc = '', from = '0', to = '0'] = m;
        const items = (statements[acc] ?? [])
          .filter((i) => i.time >= Number(from) && i.time <= Number(to))
          .map((i) => ({ currencyCode: 980, operationAmount: i.amount, hold: false, ...i }));
        return Response.json(items);
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const publicUrl = 'http://edge/functions/v1/monobank';
    api = createMonobankApi({
      db: createSupabaseMonobankDb(url, anonKey, serviceKey),
      publicUrl,
      cronSecret: CRON,
      fetch: monoFetch,
      monoBase: 'https://mono.mock',
      statementIntervalSec: 0,
      log: createLogger({ sink: () => undefined }),
    });
    const call = (path: string, body: unknown, jwt = owner.jwt) =>
      api(
        new Request(`${publicUrl}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );

    // 1) поганий токен → 400; чужий бюджет → 403
    expect(
      (await call('/connect', { householdId: hid, token: 'wrongTokenButLooksValid_1234567890' }))
        .status,
    ).toBe(400);
    expect((await call('/connect', { householdId: hid, token: TOKEN }, stranger.jwt)).status).toBe(
      403,
    );

    // 2) підключення: токен лише у Vault
    const connected = await call('/connect', { householdId: hid, token: TOKEN });
    expect(connected.status).toBe(200);
    const { connectionId } = (await connected.json()) as { connectionId: string };
    const conn = await owner.web
      .from('bank_connections')
      .select('*')
      .eq('id', connectionId)
      .single();
    expect(conn.data).toMatchObject({ status: 'pending', client_name: 'Тест Тестович' });
    expect(JSON.stringify(conn.data)).not.toContain(TOKEN);
    const audit = await owner.web.from('audit_log').select('after').eq('entity_id', connectionId);
    expect(JSON.stringify(audit.data)).not.toContain(TOKEN);
    expect(
      (await owner.web.rpc('monobank_connection_token', { p_connection_id: connectionId })).error,
    ).not.toBeNull();
    expect(
      (await stranger.web.from('bank_connections').select('id').eq('id', connectionId)).data,
    ).toEqual([]);

    const bas = await owner.web
      .from('bank_accounts')
      .select('id, external_id, currency, kind')
      .eq('connection_id', connectionId);
    const ba = Object.fromEntries((bas.data ?? []).map((b) => [b.external_id, b]));
    expect(ba.gbp?.currency).toBeNull();
    expect(ba.jar?.kind).toBe('jar');

    // 3) привʼязка: чорна → існуюча «Картка», біла й банка → нові рахунки, GBP — пропустити
    const configured = await call('/configure', {
      connectionId,
      months: 1,
      mappings: [
        { bank_account_id: ba.black?.id, mode: 'link', account_id: card.id },
        { bank_account_id: ba.white?.id, mode: 'create', name: 'Моно біла' },
        { bank_account_id: ba.jar?.id, mode: 'create' },
        { bank_account_id: ba.gbp?.id, mode: 'skip' },
      ],
    });
    expect(configured.status).toBe(200);
    expect(await configured.json()).toMatchObject({ enabled: 3, jobs: 3, webhook: 'active' });
    const hookUrl = (
      monoCalls.find((c) => c.path === '/personal/webhook')?.body as { webHookUrl: string }
    ).webHookUrl;
    expect(hookUrl).toMatch(/^http:\/\/edge\/functions\/v1\/monobank\/hook\/[A-Za-z0-9_-]{43}$/);

    // 4) імпорт: cron без секрету → 401; далі по кроку на підключення, поки не закінчиться
    expect((await api(new Request(`${publicUrl}/cron`, { method: 'POST' }))).status).toBe(401);
    for (let i = 0; i < 6; i++) {
      await api(
        new Request(`${publicUrl}/cron`, {
          method: 'POST',
          headers: { 'x-crab-cron-secret': CRON },
        }),
      );
    }
    const jobs = await owner.web
      .from('bank_import_jobs')
      .select('status, imported')
      .eq('connection_id', connectionId);
    expect((jobs.data ?? []).map((j) => j.status)).toEqual(['done', 'done', 'done']);

    const txs = await owner.web
      .from('transactions')
      .select(
        'id, merchant, amount_minor, type, category_id, account_id, deleted_at, idempotency_key, source',
      )
      .eq('household_id', hid);
    const live = (txs.data ?? []).filter((t) => t.deleted_at === null);
    const cats = await owner.web.from('categories').select('id, name').eq('household_id', hid);
    const catName = (id: string | null) => (cats.data ?? []).find((c) => c.id === id)?.name ?? null;
    const byKey = (k: string) => live.find((t) => t.idempotency_key === `mono:${k}`);
    expect(catName(byKey('b-silpo')?.category_id ?? null)).toBe('Продукти');
    expect(catName(byKey('w-taxi')?.category_id ?? null)).toBe('Таксі');
    expect(byKey('b-salary')?.type).toBe('income');
    expect(byKey('b-silpo')?.source).toBe('import');
    // перекази між своїми картками/банкою — не витрати
    expect(byKey('b-to-white')).toBeUndefined();
    expect(byKey('w-from-black')).toBeUndefined();
    expect(byKey('j-topup')).toBeUndefined();
    const transfers = await owner.web
      .from('transfers')
      .select('from_amount_minor, source')
      .eq('household_id', hid);
    expect((transfers.data ?? []).map((t) => t.from_amount_minor).sort()).toEqual(
      [100_000, 50_000].sort(),
    );

    // баланс нових рахунків = баланс моно
    const balances = await svc.accounts.listWithBalances(hid);
    const white = balances.find((a) => a.name === 'Моно біла');
    const jar = balances.find((a) => a.name === 'Банка «Відпустка»');
    expect(white?.balance.amount).toBe(300_000n);
    expect(jar?.balance.amount).toBe(550_000n);

    // можливий дубль: ручна кава і кава з банку
    const dup = await owner.web
      .from('bank_items')
      .select('id, review_status, duplicate_of')
      .eq('review_status', 'pending');
    expect(dup.data).toHaveLength(1);
    expect(
      (
        await owner.web.rpc('resolve_bank_duplicate', {
          p_item_id: dup.data?.[0]?.id ?? '',
          p_action: 'drop_other',
        })
      ).error,
    ).toBeNull();
    const manual = await owner.web
      .from('transactions')
      .select('deleted_at')
      .eq('id', dup.data?.[0]?.duplicate_of ?? '')
      .single();
    expect(manual.data?.deleted_at).not.toBeNull();

    // 5) вебхук: повтор тієї ж операції не дублює; нова — зʼявляється; чужий секрет → 404
    const hook = (item: unknown, target = hookUrl) =>
      api(
        new Request(target, {
          method: 'POST',
          body: JSON.stringify({
            type: 'StatementItem',
            data: { account: 'black', statementItem: item },
          }),
        }),
      );
    const silpo = statements.black?.[0];
    expect((await hook({ ...silpo, currencyCode: 980, hold: true })).status).toBe(200);
    const fresh = {
      id: 'b-new',
      time: now - 60,
      amount: -9_900,
      mcc: 5912,
      description: 'Аптека Доброго дня',
      balance: 827_550,
      currencyCode: 980,
      operationAmount: -9_900,
      hold: true,
    };
    expect((await hook(fresh)).status).toBe(200);
    expect((await hook(fresh)).status).toBe(200);
    expect((await hook(fresh, `${publicUrl}/hook/${'x'.repeat(43)}`)).status).toBe(404);
    const after = await owner.web
      .from('transactions')
      .select('id')
      .eq('household_id', hid)
      .like('idempotency_key', 'mono:%')
      .is('deleted_at', null);
    expect((after.data ?? []).length).toBe(
      live.filter((t) => t.idempotency_key?.startsWith('mono:')).length + 1,
    );
    const pharmacy = await owner.web
      .from('transactions')
      .select('category_id')
      .eq('idempotency_key', 'mono:b-new')
      .single();
    expect(catName(pharmacy.data?.category_id ?? null)).toBe('Аптека');
    const blackBa = await owner.web
      .from('bank_accounts')
      .select('balance_minor')
      .eq('id', ba.black?.id ?? '')
      .single();
    expect(blackBa.data?.balance_minor).toBe(827_550);

    // 6) відключення: чужий не може; власник — вебхук знято, токен видалено, операції лишились
    expect((await call('/disconnect', { connectionId }, stranger.jwt)).status).toBe(403);
    expect((await call('/disconnect', { connectionId })).status).toBe(200);
    expect(monoCalls.filter((c) => c.path === '/personal/webhook').at(-1)?.body).toEqual({
      webHookUrl: '',
    });
    const gone = await admin.rpc('monobank_connection_token', { p_connection_id: connectionId });
    expect(gone.data).toBeNull();
    const disc = await owner.web
      .from('bank_connections')
      .select('status')
      .eq('id', connectionId)
      .single();
    expect(disc.data?.status).toBe('disconnected');
    expect((await hook({ ...fresh, id: 'b-after' })).status).toBe(404);
    const kept = await owner.web
      .from('transactions')
      .select('id')
      .eq('household_id', hid)
      .like('idempotency_key', 'mono:%');
    expect((kept.data ?? []).length).toBeGreaterThan(3);
  }, 60_000);
});
