// Димовий тест Edge Function «monobank» у Deno (CI): bundle завантажується без node:* і віддає
// коректні статуси без жодного реального токена.
// `deno test --allow-env --allow-read supabase/functions/monobank/smoke.test.ts`
// @ts-types="./bundle.d.ts"
import { createMonobankEdgeHandler } from './bundle.js';

const env: Record<string, string> = {
  SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  MONOBANK_CRON_SECRET: 'cron-secret-for-smoke-test',
  CRAB_WEB_ORIGIN: 'https://crab.example',
};

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`expected ${String(expected)}, got ${String(actual)}`);
}

const hook = 'http://edge/monobank/hook/' + 'a'.repeat(43);

Deno.test('healthz, CORS, перевірка URL вебхука (GET → строго 200)', async () => {
  const handle = createMonobankEdgeHandler((n) => env[n]);
  const ok = await handle(new Request('http://edge/monobank/healthz'));
  assertEquals(ok.status, 200);
  assertEquals(await ok.text(), 'ok');
  const pre = await handle(new Request('http://edge/monobank/connect', { method: 'OPTIONS' }));
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get('access-control-allow-origin'), 'https://crab.example');
  const get = await handle(new Request(hook));
  assertEquals(get.status, 200);
  await get.body?.cancel();
});

Deno.test('без JWT → 401; cron без секрету → 401; інші події вебхука → 200', async () => {
  const handle = createMonobankEdgeHandler((n) => env[n]);
  const noAuth = await handle(
    new Request('http://edge/monobank/connect', { method: 'POST', body: '{}' }),
  );
  assertEquals(noAuth.status, 401);
  await noAuth.body?.cancel();
  const cron = await handle(new Request('http://edge/monobank/cron', { method: 'POST' }));
  assertEquals(cron.status, 401);
  await cron.body?.cancel();
  const other = await handle(
    new Request(hook, { method: 'POST', body: JSON.stringify({ type: 'Ping' }) }),
  );
  assertEquals(other.status, 200);
  await other.body?.cancel();
});
