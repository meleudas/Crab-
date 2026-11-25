import { writeFileSync } from 'node:fs';
import {
  type AiCallRecord,
  AiProviderError,
  type AiProvider,
  createFakeAiProvider,
  scriptedAdvisorReply,
  withRetry,
} from '@crab/ai';
import { RATE_LIMITS } from '@crab/core';
import { describe, expect, it } from 'vitest';
import type { OpsHealth } from './backend.js';
import { createHarness, plain } from './harness.test-utils.js';
import { createLogger } from './observability.js';
import { createRequestHandler } from './webhook.js';

const call = (costUsd: number): AiCallRecord => ({
  purpose: 'advisor',
  provider: 'fake',
  model: 'fake-advisor',
  promptVersion: 'advisor-v1',
  status: 'invalid',
  error: 'ungrounded: 1 280 грн, «Таксі»',
  inputTokens: 1000,
  outputTokens: 100,
  audioSeconds: null,
  costUsd,
  latencyMs: 900,
});

const healthy: OpsHealth = {
  db: 'ok',
  at: '2026-11-24T10:00:00Z',
  jobs: { pending: 2, overdue: 0, stale_running: 0, failed_24h: 0, oldest_overdue_sec: 0 },
  last_backup: { at: '2026-11-24T00:30:00Z', age_hours: 9.5, bytes: 2_400_000 },
  cron: ['kick-notifier', 'weekly-digests', 'monthly-digests', 'purge-jobs', 'purge-ops'].map(
    (name) => ({ name, active: true }),
  ),
};

describe('фаза 10: hardening бота', () => {
  it('ліміт частоти household: попередження один раз, далі тиша; AI-ліміт — окремо', async () => {
    const h = await createHarness({
      ai: createFakeAiProvider({ chatFallback: scriptedAdvisorReply }),
    });
    await h.link();
    // привʼязка (/start <токен>) у ліміт не входить
    for (let i = 0; i < RATE_LIMITS.bot.limit; i++) await h.say('/today');
    const before = h.tg.messages.length;
    const warned = await h.say('/today');
    expect(plain(warned?.text ?? '')).toBe(
      '⏳ Забагато повідомлень від вашого бюджету за кілька хвилин. Я відповім знову за 5 хв — нічого не загублено, просто повторіть.',
    );
    await h.say('кава 65');
    expect(h.tg.messages.length).toBe(before + 1); // друге понад ліміт — мовчки
    h.note('… (60 повідомлень за 5 хв — ліміт household)');
  });

  it('AI-ліміт household: порадник, голос і складний текст → мʼякі відповіді, запис за правилами', async () => {
    const ai = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
    const h = await createHarness({ ai });
    await h.link();
    for (let i = 0; i < RATE_LIMITS.ai.limit; i++) await h.svc.households.consumeRate(h.hid, 'ai');
    const adv = await h.say('Скільки витратили на таксі цього місяця?');
    expect(plain(adv?.text ?? '')).toMatch(/^⏳ Забагато AI-запитів від вашого бюджету за годину/);
    expect(ai.chats).toHaveLength(0);
    const v = await h.voice('v1');
    expect(plain(v?.text ?? '')).toMatch(/^⏳ Забагато AI-запитів/);
    const card = await h.say('вчора в атб лишив 430');
    expect(plain(card?.text ?? '')).toContain(
      'ℹ️ Забагато AI-запитів за годину — розібрав за правилами, перевірте.',
    );
    expect(ai.requests).toHaveLength(0);
    // простий запис AI не кличе, тож і ліміт AI не чіпає
    const simple = await h.say('кава 65');
    expect(plain(simple?.text ?? '')).not.toContain('AI-запитів');
    const file = process.env.BOT_TRANSCRIPT_FILE_P10;
    if (file) writeFileSync(file, `${h.transcript.join('\n\n')}\n`);
  });

  it('витрати на AI: 50 / 80 / 100 % денного ліміту → власнику, кожен поріг раз; журнал без сум', async () => {
    const h = await createHarness();
    await h.link();
    const session = await h.mem.backend.session('user-1');
    await session.llmCalls.record(h.hid, [call(0.3)]);
    await h.bot.notifier.drain();
    expect(h.tg.messages).toHaveLength(1); // лише привітання: 30% — без алерту
    await session.llmCalls.record(h.hid, [call(0.25)]);
    await h.bot.notifier.drain();
    expect(plain(h.tg.messages.at(-1)?.text ?? '')).toBe(
      '💸 AI-витрати бюджету «Сімʼя» сьогодні: $0.55 з $1.00 денного ліміту (50%).\nЛіміт змінює owner у web → Налаштування → AI-розпізнавання.',
    );
    // одразу 80 → 100: одне повідомлення про найвищий поріг
    await session.llmCalls.record(h.hid, [call(0.5)]);
    await h.bot.notifier.drain();
    await session.llmCalls.record(h.hid, [call(0.1)]);
    await h.bot.notifier.drain();
    const texts = h.tg.messages.slice(1).map((m) => plain(m.text));
    expect(texts).toHaveLength(2);
    expect(texts[1]).toMatch(/^⛔ Денний ліміт AI бюджету «Сімʼя» вичерпано: \$1\.05 з \$1\.00\./);
    expect(h.mem.queue.filter((j) => j.kind === 'ai_cost_alert')).toHaveLength(2);
    expect(h.mem.llmCalls[0]?.error).toBe('ungrounded: ‹сума›, «‹назва›»');
    const file = process.env.BOT_COST_FILE_P10;
    if (file) writeFileSync(file, `${texts.join('\n\n────────\n\n')}\n`);
  });

  it('OpenRouter тимчасово впав → повтор з backoff, користувач отримує AI-картку', async () => {
    const base = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
    let failures = 2;
    const flaky: AiProvider = {
      ...base,
      chat: (r) =>
        failures-- > 0
          ? Promise.reject(new AiProviderError('unavailable', 'OpenRouter 503', 503))
          : base.chat(r),
    };
    const sleeps: number[] = [];
    const ai = withRetry(flaky, {
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random: () => 0.5,
    });
    const h = await createHarness({ ai });
    await h.svc.transactions.create({
      householdId: h.hid,
      accountId: h.mono.id,
      type: 'expense',
      amount: '1280',
      localDate: '2026-11-18',
      categoryId: h.taxi.id,
    });
    await h.link();
    const m = await h.say('Скільки витратили на таксі цього місяця?');
    expect(plain(m?.text ?? '')).toContain('Витрати: 1 280 грн');
    expect(sleeps).toEqual([250, 500]);

    // збій не минає → відповідь порадника з того, що встигли порахувати, або «недоступний»
    failures = 100;
    const down = await h.say('Як справи з бюджетами?');
    expect(plain(down?.text ?? '')).toMatch(/недоступн|Немає даних|📅/);
  });

  it('глибока перевірка здоровʼя: 200 ok / degraded, 503 коли черга стоїть або БД лежить', async () => {
    const h = await createHarness();
    const lines: string[] = [];
    const handle = createRequestHandler(h.bot, {
      secret: 's',
      logger: createLogger({ sink: (_l, line) => lines.push(line) }),
      health: { aiConfigured: true, release: 'test' },
    });
    const get = async (path: string) => {
      const res = await handle(new Request(`http://bot${path}`));
      return { status: res.status, body: await res.text() };
    };
    const shallow = await handle(new Request('http://bot/healthz'));
    expect(shallow.status).toBe(200);
    expect(await shallow.text()).toBe('ok');
    expect(shallow.headers.get('cache-control')).toBe('no-store');
    expect(await get('/healthz')).toEqual({ status: 200, body: 'ok' });
    h.mem.setHealth(healthy);
    let r = await get('/healthz?deep=1');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toMatchObject({ status: 'ok', release: 'test' });
    h.mem.setHealth({ ...healthy, last_backup: null });
    r = await get('/healthz?deep=1');
    expect(JSON.parse(r.body)).toMatchObject({
      status: 'degraded',
      checks: { backup: { status: 'warn' } },
    });
    h.mem.setHealth({
      ...healthy,
      jobs: { ...healthy.jobs, overdue: 3, oldest_overdue_sec: 4000 },
      last_backup: { ...(healthy.last_backup ?? { at: '', bytes: 0 }), age_hours: 50 },
    });
    r = await get('/healthz?deep=1');
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body)).toMatchObject({
      status: 'fail',
      checks: { queue: { status: 'fail' }, backup: { status: 'fail' } },
    });
    const file = process.env.HEALTH_FILE_P10;
    if (file) writeFileSync(file, `${JSON.stringify(JSON.parse(r.body), null, 2)}\n`);
    h.mem.backend.health = () => Promise.reject(new Error('connect ECONNREFUSED'));
    r = await get('/healthz?deep=1');
    expect(r.status).toBe(503);
    expect(lines.some((l) => l.includes('"msg":"health check failed"'))).toBe(true);
  });
});
