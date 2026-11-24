// Димовий тест Edge Function у Deno (CI): bundle завантажується без node:* і віддає коректні статуси
// без жодного реального ключа. `deno test --allow-env supabase/functions/telegram-bot/smoke.test.ts`
// @ts-types="./bundle.d.ts"
import { createEdgeHandler } from './bundle.js';

const env: Record<string, string> = {
  TELEGRAM_BOT_TOKEN: '123:TEST',
  SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  CRAB_JWT_SECRET: 'jwt-secret',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  CRAB_NOTIFIER_SECRET: 'notify-secret',
};

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`expected ${String(expected)}, got ${String(actual)}`);
}

Deno.test('healthz', async () => {
  const handle = createEdgeHandler((n) => env[n]);
  const res = await handle(new Request('http://edge/telegram-bot/healthz'));
  assertEquals(res.status, 200);
  assertEquals(await res.text(), 'ok');
});

Deno.test('webhook без секрету → 401, невідомий шлях → 404', async () => {
  const handle = createEdgeHandler((n) => env[n]);
  const res = await handle(
    new Request('http://edge/telegram-bot/telegram/webhook', { method: 'POST', body: '{}' }),
  );
  assertEquals(res.status, 401);
  await res.body?.cancel();
  const nf = await handle(new Request('http://edge/telegram-bot/nope', { method: 'POST' }));
  assertEquals(nf.status, 404);
  await nf.body?.cancel();
});

Deno.test('webhook з секретом, але битий JSON → 400; notify без секрету → 401', async () => {
  const handle = createEdgeHandler((n) => env[n]);
  const bad = await handle(
    new Request('http://edge/telegram-bot/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'hook-secret' },
      body: 'not json',
    }),
  );
  assertEquals(bad.status, 400);
  await bad.body?.cancel();
  const notify = await handle(new Request('http://edge/telegram-bot/notify', { method: 'POST' }));
  assertEquals(notify.status, 401);
  await notify.body?.cancel();
});

Deno.test('без обовʼязкової змінної → 500 misconfigured', async () => {
  const handle = createEdgeHandler((n) => (n === 'TELEGRAM_BOT_TOKEN' ? undefined : env[n]));
  const res = await handle(new Request('http://edge/telegram-bot/healthz'));
  assertEquals(res.status, 500);
  assertEquals(await res.text(), 'misconfigured: TELEGRAM_BOT_TOKEN');
});

Deno.test('фаза 10: /healthz?deep=1 без БД → 503 JSON (для uptime-монітора)', async () => {
  const handle = createEdgeHandler((n) => env[n]);
  const res = await handle(new Request('http://edge/telegram-bot/healthz?deep=1'));
  assertEquals(res.status, 503);
  const body = await res.json();
  assertEquals(body.status, 'fail');
  assertEquals(body.checks.db.status, 'fail');
});
