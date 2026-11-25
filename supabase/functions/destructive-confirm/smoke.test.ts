import { createHandler } from './index.ts';

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`expected ${String(expected)}, got ${String(actual)}`);
}

const env: Record<string, string> = {
  SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  CRAB_WEB_ORIGIN: 'https://crab.example',
};

Deno.test('healthz', async () => {
  const handle = createHandler((n) => env[n]);
  const res = await handle(new Request('http://edge/destructive-confirm/healthz'));
  assertEquals(res.status, 200);
  assertEquals(await res.text(), 'ok');
});

Deno.test('без токена → 401; GET не healthz → 405', async () => {
  const handle = createHandler((n) => env[n]);
  const res = await handle(
    new Request('http://edge/destructive-confirm', { method: 'POST', body: '{}' }),
  );
  assertEquals(res.status, 401);
  await res.body?.cancel();
  const get = await handle(new Request('http://edge/destructive-confirm', { method: 'GET' }));
  assertEquals(get.status, 405);
  await get.body?.cancel();
});

Deno.test('OPTIONS → CORS', async () => {
  const handle = createHandler((n) => env[n]);
  const res = await handle(new Request('http://edge/destructive-confirm', { method: 'OPTIONS' }));
  assertEquals(res.status, 204);
  assertEquals(res.headers.get('Access-Control-Allow-Origin'), 'https://crab.example');
  await res.body?.cancel();
});
