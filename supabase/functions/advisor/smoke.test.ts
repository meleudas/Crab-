// Димовий тест Edge Function «advisor» у Deno (CI): bundle завантажується без node:* і віддає
// коректні статуси без жодного реального ключа.
// `deno test --allow-env --allow-read supabase/functions/advisor/smoke.test.ts`
// @ts-types="./bundle.d.ts"
import { createAdvisorEdgeHandler } from './bundle.js';

const env: Record<string, string> = {
  SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_ANON_KEY: 'anon',
  CRAB_WEB_ORIGIN: 'https://crab.example',
};

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`expected ${String(expected)}, got ${String(actual)}`);
}

Deno.test('CORS preflight і healthz', async () => {
  const handle = createAdvisorEdgeHandler((n) => env[n]);
  const pre = await handle(new Request('http://edge/advisor', { method: 'OPTIONS' }));
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get('access-control-allow-origin'), 'https://crab.example');
  const ok = await handle(new Request('http://edge/advisor/healthz'));
  assertEquals(ok.status, 200);
  assertEquals(await ok.text(), 'ok');
});

Deno.test('без JWT → 401, битий JSON → 400, поганий запит → 400', async () => {
  const handle = createAdvisorEdgeHandler((n) => env[n]);
  const noAuth = await handle(new Request('http://edge/advisor', { method: 'POST', body: '{}' }));
  assertEquals(noAuth.status, 401);
  await noAuth.body?.cancel();
  const headers = { authorization: 'Bearer test.jwt.token' };
  const bad = await handle(
    new Request('http://edge/advisor', { method: 'POST', headers, body: '{' }),
  );
  assertEquals(bad.status, 400);
  await bad.body?.cancel();
  const empty = await handle(
    new Request('http://edge/advisor', {
      method: 'POST',
      headers,
      body: JSON.stringify({ householdId: 'nope', question: '' }),
    }),
  );
  assertEquals(empty.status, 400);
  await empty.body?.cancel();
});

Deno.test('без SUPABASE_URL → 500 misconfigured', async () => {
  const handle = createAdvisorEdgeHandler(() => undefined);
  const res = await handle(new Request('http://edge/advisor', { method: 'POST' }));
  assertEquals(res.status, 500);
  assertEquals(await res.text(), 'misconfigured: SUPABASE_URL');
});

Deno.test(
  'фаза 10: глибока перевірка — Supabase недоступний → 503 JSON, AI не налаштовано',
  async () => {
    const handle = createAdvisorEdgeHandler((n) => env[n]);
    const res = await handle(new Request('http://edge/advisor/healthz?deep=1'));
    assertEquals(res.status, 503);
    const body = await res.json();
    assertEquals(body.status, 'fail');
    assertEquals(body.checks.supabase.status, 'fail');
    assertEquals(body.checks.ai.status, 'warn');
  },
);
