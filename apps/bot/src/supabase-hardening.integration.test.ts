/**
 * Фаза 10 проти локального Supabase: ліміт частоти household (RPC = RATE_LIMITS, 429 у порадника),
 * алерт витрат на AI власнику (тригер на llm_calls → черга → Telegram), маскування журналу AI,
 * глибока перевірка здоровʼя через ops_health.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { type AiCallRecord, createFakeAiProvider, scriptedAdvisorReply } from '@crab/ai';
import { RATE_LIMITS, createFinanceServices } from '@crab/core';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createAdvisorApi } from './advisor-api.js';
import { createBot } from './bot.js';
import { createLogger } from './observability.js';
import { createSupabaseBotBackend, createSupabaseLlmCallStore } from './supabase-backend.js';
import { createFakeTelegram } from './telegram.js';
import { createRequestHandler } from './webhook.js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const jwtSecret = process.env.SUPABASE_JWT_SECRET;
const enabled = Boolean(url && anonKey && serviceKey && jwtSecret);

const quiet = () => createLogger({ sink: () => undefined });

describe.skipIf(!enabled)('Фаза 10: hardening (інтеграція)', () => {
  it('ліміт частоти, 429 порадника, алерт витрат власнику, маскування журналу, здоровʼя', async () => {
    if (!url || !anonKey || !serviceKey || !jwtSecret) throw new Error('env');
    const admin: CrabSupabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });
    const email = `it10-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    const web: CrabSupabaseClient = createClient(url, anonKey, { auth: { persistSession: false } });
    const signed = await web.auth.signInWithPassword({ email, password });
    if (signed.error) throw signed.error;
    const jwt = signed.data.session.access_token;
    const svc = createFinanceServices(createSupabaseFinanceRepository(web));
    const hid = await svc.households.create({ name: 'Фаза 10', displayName: 'Власник' });

    // 1) ліміт частоти: числа в БД = RATE_LIMITS ядра
    const first = await svc.households.consumeRate(hid, 'ai');
    expect(first).toMatchObject({ allowed: true, hits: 1, limit: RATE_LIMITS.ai.limit });
    expect((await svc.households.consumeRate(hid, 'bot')).limit).toBe(RATE_LIMITS.bot.limit);
    for (let i = 1; i < RATE_LIMITS.ai.limit; i++) await svc.households.consumeRate(hid, 'ai');

    // 2) порадник понад ліміт → 429 з Retry-After, модель не викликається
    const provider = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
    const api = createAdvisorApi({ url, anonKey, provider, log: quiet() });
    const res = await api(
      new Request('http://edge/functions/v1/advisor', {
        method: 'POST',
        headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify({ householdId: hid, question: 'Скільки витратили?' }),
      }),
    );
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(res.headers.get('x-correlation-id')).toMatch(/^[0-9a-f]{16}$/);
    expect(res.headers.get('access-control-expose-headers')).toContain('retry-after');
    expect(await res.json()).toMatchObject({ error: 'rate_limited' });
    expect(provider.chats).toHaveLength(0);

    // 3) Telegram власника + витрати на AI → алерт
    const link = await svc.telegram.createLink(hid, 'crab_test_bot');
    const tg = createFakeTelegram();
    const backend = createSupabaseBotBackend({
      url,
      anonKey,
      serviceRoleKey: serviceKey,
      jwtSecret,
    });
    const bot = createBot({ telegram: tg, backend, quietHours: false, logger: quiet() });
    const tgUser = randomInt(1_000_000, 2_000_000_000);
    await bot.handleUpdate({
      update_id: randomInt(1, 2 ** 40),
      message: {
        message_id: 1,
        date: Math.floor(Date.now() / 1000),
        chat: { id: tgUser, type: 'private' },
        from: { id: tgUser, username: 'owner' },
        text: `/start ${link.token}`,
      },
    });
    const store = createSupabaseLlmCallStore(web);
    const record = (costUsd: number): AiCallRecord => ({
      purpose: 'advisor',
      provider: 'openai',
      model: 'gpt-4.1',
      promptVersion: 'advisor-v1',
      status: 'invalid',
      error: 'ungrounded: 2 450 грн, «Пузата Хата»',
      inputTokens: 1000,
      outputTokens: 100,
      audioSeconds: null,
      costUsd,
      latencyMs: 800,
    });
    await store.record(hid, [record(0.6)]);
    await bot.notifier.drain();
    const mine = () => tg.messages.filter((m) => m.chatId === tgUser).map((m) => m.text);
    expect(mine().at(-1)).toBe(
      '💸 AI-витрати household «Фаза 10» сьогодні: $0.60 з $1.00 денного ліміту (50%).\nЛіміт змінює owner у web → Налаштування → AI-розпізнавання.',
    );
    await store.record(hid, [record(0.5)]);
    await bot.notifier.drain();
    expect(mine().at(-1)).toMatch(
      /^⛔ Денний ліміт AI household «Фаза 10» вичерпано: \$1\.10 з \$1\.00\./,
    );
    await bot.notifier.drain();
    expect(mine().filter((t) => /^(💸|⛔)/u.test(t))).toHaveLength(2);

    // 4) у журналі AI — без сум і назв
    const { data: rows } = await web.from('llm_calls').select('error').eq('household_id', hid);
    expect(rows?.map((r) => r.error)).toEqual([
      'ungrounded: ‹сума›, «‹назва›»',
      'ungrounded: ‹сума›, «‹назва›»',
    ]);

    // 5) глибока перевірка здоровʼя: справжній ops_health
    const handle = createRequestHandler(bot, {
      secret: 's',
      logger: quiet(),
      health: { aiConfigured: false },
    });
    const health = await handle(new Request('http://bot/healthz?deep=1'));
    const body = (await health.json()) as { checks: Record<string, { status: string }> };
    expect(body.checks.db?.status).toBe('ok');
    expect(body.checks.ai?.status).toBe('warn');
    expect(['ok', 'warn', 'fail']).toContain(body.checks.queue?.status);
  });
});
