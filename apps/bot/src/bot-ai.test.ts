import { writeFileSync } from 'node:fs';
import { AiProviderError, type JsonCompletionRequest, createFakeAiProvider } from '@crab/ai';
import { describe, expect, it } from 'vitest';
import { CHAT, createHarness, plain } from './harness.test-utils.js';
import { createRequestHandler } from './webhook.js';

/** Відповідь «моделі» у форматі схеми; аліаси беремо з промпту за назвою. */
function reply(
  o: Partial<{
    kind: string;
    amount: string | null;
    category: string | null;
    account: string | null;
    from: string | null;
    to: string | null;
    merchant: string | null;
    note: string | null;
    date: string | null;
    confidence: number;
  }>,
) {
  return (req: JsonCompletionRequest) => {
    const alias = (prefix: string, name: string | null | undefined) =>
      name
        ? (req.user
            .split('\n')
            .find(
              (l) =>
                l.startsWith(prefix) &&
                (l.split(' | ')[1] === name || l.split(' | ')[1]?.endsWith(`/ ${name}`)),
            )
            ?.split(' | ')[0] ?? null)
        : null;
    return JSON.stringify({
      kind: o.kind ?? 'expense',
      amount: o.amount ?? null,
      currency: null,
      date: o.date ?? null,
      category_id: alias('c', o.category),
      account_id: alias('a', o.account),
      from_account_id: alias('a', o.from),
      to_account_id: alias('a', o.to),
      merchant: o.merchant ?? null,
      note: o.note ?? null,
      confidence: o.confidence ?? 0.9,
    });
  };
}

describe('AI-розбір тексту (фаза 5)', () => {
  it('перефразування → AI-картка; без «Зберегти» нічого не записано навіть за 100% впевненості', async () => {
    const ai = createFakeAiProvider({
      replies: [
        reply({
          amount: '430',
          category: 'Продукти',
          merchant: 'АТБ',
          date: '2026-11-23',
          confidence: 1,
        }),
      ],
    });
    const h = await createHarness({ ai });
    await h.link();
    const card = await h.say('вчора в атб лишив 430');
    expect(plain(card?.text ?? '')).toContain('✨ Розпізнано AI · впевненість 100%');
    expect(card?.text).toContain('🧾 Витрата · 430 грн');
    expect(card?.text).toContain('Їжа › Продукти');
    expect(card?.text).toContain('Місце: АТБ');
    expect(card?.text).toContain('Дата: вчора, 23.11.2026');
    expect(h.buttons(card)).toEqual(['✅ Зберегти', '✏️ Змінити', '❌ Скасувати']);
    expect(h.mem.repo.transactions).toHaveLength(0);
    expect(h.tg.actions).toEqual([{ chatId: CHAT, action: 'typing' }]);
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions[0]).toMatchObject({
      merchant: 'АТБ',
      source: 'telegram_text',
      categoryId: h.groceries.id,
      localDate: '2026-11-23',
    });
    expect(h.mem.llmCalls).toEqual([
      expect.objectContaining({
        purpose: 'parse_entry',
        status: 'ok',
        accepted: true,
        corrected: false,
      }),
    ]);
  });

  it('модель «придумала» суму → беремо з тексту і просимо перевірити', async () => {
    const ai = createFakeAiProvider({
      replies: [reply({ amount: '105', category: 'Кафе й ресторани' })],
    });
    const h = await createHarness({ ai });
    await h.link();
    const card = await h.say('кава 65 і круасан з собою');
    expect(card?.text).toContain('Витрата · 65 грн');
    expect(card?.text).toContain('⚠️ Перевірте суму');
  });

  it('AI недоступний → розбір правилами з позначкою, запис не втрачено', async () => {
    const ai = createFakeAiProvider({ fallback: new AiProviderError('unavailable', '503') });
    const h = await createHarness({ ai });
    await h.link();
    const card = await h.say('продукти 1250 сільпо з моно');
    expect(card?.text).toContain('ℹ️ AI зараз недоступний — розібрав за правилами');
    expect(card?.text).toContain('1 250 грн');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions).toHaveLength(1);
    expect(h.mem.llmCalls.map((c) => c.status)).toEqual(['error']);
  });

  it('скасування → llm_calls.accepted = false; виправлення → corrected = true', async () => {
    const ai = createFakeAiProvider({
      replies: [
        reply({ kind: 'income', amount: '2000', note: 'від мами' }),
        reply({ amount: '640', category: 'Кафе й ресторани', date: '2026-11-23' }),
      ],
    });
    const h = await createHarness({ ai });
    await h.link();
    await h.say('мама подарувала 2000');
    await h.click('❌ Скасувати');
    expect(h.mem.llmCalls[0]).toMatchObject({ accepted: false });
    await h.say('обід з колегами 640 вчора');
    await h.click('✏️ Змінити');
    await h.click('📅 Дата');
    await h.click('Сьогодні');
    await h.click('✅ Зберегти');
    expect(h.mem.llmCalls[1]).toMatchObject({ accepted: true, corrected: true });
  });
});

describe('голосові (фаза 5)', () => {
  it('голосове → «Слухаю…» → картка з розпізнаним текстом → telegram_voice', async () => {
    const ai = createFakeAiProvider({
      transcripts: ['продукти шістсот сорок вчора готівкою'],
      replies: [
        reply({ amount: '640', category: 'Продукти', account: 'Готівка', date: '2026-11-23' }),
      ],
    });
    const h = await createHarness({ ai });
    await h.link();
    const card = await h.voice('v1', 4);
    expect(h.tg.log.find((e) => e.text === '🎙 Слухаю…')).toBeDefined();
    expect(card?.text).toContain('🎙 «продукти шістсот сорок вчора готівкою»');
    expect(card?.text).toContain('640 грн');
    expect(card?.text).toContain('⚠️ Перевірте суму'); // сума словами
    expect(card?.text).toContain('Рахунок: Готівка');
    expect(ai.audio[0]).toMatchObject({ mimeType: 'audio/ogg', language: 'uk', durationSec: 4 });
    expect(ai.audio[0]?.prompt).toContain('Monobank');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions[0]).toMatchObject({
      source: 'telegram_voice',
      accountId: h.cash.id,
    });
    expect(h.mem.llmCalls.map((c) => [c.purpose, c.accepted])).toEqual([
      ['transcribe', true],
      ['parse_entry', true],
    ]);
  });

  it('без AI — пояснення; задовге — відмова; помилка розпізнавання — чесне повідомлення', async () => {
    const off = await createHarness();
    await off.link();
    expect((await off.voice('v1'))?.text).toContain('OPENROUTER_API_KEY');

    const ai = createFakeAiProvider({
      transcripts: [new AiProviderError('unavailable', 'down'), '   '],
    });
    const h = await createHarness({ ai });
    await h.link();
    expect((await h.voice('long', 600))?.text).toContain('до 2 хвилин');
    expect((await h.voice('v2'))?.text).toContain('Не вдалося розпізнати голосове');
    expect((await h.voice('v3'))?.text).toContain('Не почув слів');
    expect(h.mem.repo.transactions).toHaveLength(0);
    expect(h.mem.llmCalls.every((c) => c.accepted === false)).toBe(true);
  });

  it('фото чека без AI — підказка писати текстом', async () => {
    const h = await createHarness();
    await h.link();
    expect((await h.photo())?.text).toContain('Розпізнавання чеків вимкнене');
  });
});

describe('навчання категорій (фаза 5)', () => {
  it('виправив категорію → правило «кава → Продукти» лише для мене → наступного разу пропонує її', async () => {
    const h = await createHarness();
    await h.link();
    await h.say('кава 65');
    await h.click('✏️ Змінити');
    await h.click('🏷 Категорія');
    await h.click('🍽️ Їжа ›');
    await h.click('Продукти');
    const saved = await h.click('✅ Зберегти');
    expect(saved?.text).toContain('🧠 Запамʼятав: «кава» → 🍽️ Їжа › Продукти');
    expect(h.mem.repo.categoryRules).toEqual([
      expect.objectContaining({ pattern: 'кава', categoryId: h.groceries.id, hits: 0 }),
    ]);
    const next = await h.say('каву 80');
    expect(next?.text).toContain('Їжа › Продукти');
    expect(next?.text).toContain('🧠 Категорія з вашого правила');
    const done = await h.click('✅ Зберегти');
    expect(done?.text).not.toContain('Запамʼятав');
    expect(h.mem.repo.categoryRules[0]?.hits).toBe(1);
  });
});

describe('алерти бюджетів у Telegram (фаза 5)', () => {
  it('web-витрата → push; перетин 100% того ж дня — push; далі тиша (фаза 6: лише перетин порогу)', async () => {
    let now = '2026-11-24T10:00:00Z';
    const h = await createHarness({ clock: () => now });
    await h.link();
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.cafe.id, amount: '1000' });
    const web = (amount: string) =>
      h.svc.transactions.create({
        householdId: h.hid,
        accountId: h.mono.id,
        type: 'expense',
        amount,
        categoryId: h.cafe.id,
      });
    await web('850');
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 1 });
    h.note('— (витрату 850 грн записано у web; cron викликав /notify) —');
    expect(plain(h.tg.last(CHAT)?.text ?? '')).toBe(
      '⚠️ Ліміт «Кафе й ресторани»: використано 85% (850 грн з 1 000 грн).',
    );
    await web('10'); // 86% — поріг не перетнуто, щоденних нагадувань немає
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 0 });
    await web('200'); // 106% того ж дня — перетнуто 100%
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 1 });
    expect(plain(h.tg.last(CHAT)?.text ?? '')).toContain('🚨 Ліміт «Кафе й ресторани» перевищено');
    now = '2026-11-25T09:00:00Z';
    await web('10');
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 0 }); // рівень уже був цього місяця
  });

  it('збереження в боті: попередження в картці, без дубля push; вимкнені алерти — тиша', async () => {
    const h = await createHarness();
    await h.link();
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.cafe.id, amount: '100' });
    await h.say('кава 90');
    const saved = await h.click('✅ Зберегти');
    expect(plain(saved?.text ?? '')).toContain('⚠️ Ліміт «Кафе й ресторани»: використано 90%');
    const pushes = h.tg.log.filter((e) => e.kind === 'send' && e.text.includes('Ліміт «'));
    expect(pushes).toHaveLength(0);

    await h.svc.households.setBudgetNotifications(h.hid, false);
    expect((await h.svc.households.settings(h.hid)).budgetAlerts).toBe(false);
    await h.svc.transactions.create({
      householdId: h.hid,
      accountId: h.mono.id,
      type: 'expense',
      amount: '500',
      categoryId: h.cafe.id,
      localDate: '2026-11-25',
    });
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 0 });
  });

  it('POST /notify з секретом розбирає чергу; без секрету — 401', async () => {
    const h = await createHarness();
    await h.link();
    const handle = createRequestHandler(h.bot, { secret: 'hook', notifierSecret: 'n0t1fy' });
    expect(
      (await handle(new Request('http://x/telegram-bot/notify', { method: 'POST' }))).status,
    ).toBe(401);
    const res = await handle(
      new Request('http://x/telegram-bot/notify', {
        method: 'POST',
        headers: { 'x-crab-notifier-secret': 'n0t1fy' },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jobs: 0, sent: 0 });
    expect((await handle(new Request('http://x/telegram-bot/healthz'))).status).toBe(200);
  });
});

describe('кеш AI-розбору', () => {
  it('другий такий самий текст не кличе модель', async () => {
    const ai = createFakeAiProvider({
      fallback: reply({
        amount: '430',
        category: 'Продукти',
        merchant: 'АТБ',
        date: '2026-11-23',
        confidence: 1,
      }),
    });
    const h = await createHarness({ ai });
    await h.link();
    const first = await h.say('вчора в атб лишив 430');
    expect(plain(first?.text ?? '')).toContain('✨ Розпізнано AI');
    expect(ai.requests).toHaveLength(1);
    const second = await h.say('  Вчора в АТБ лишив 430 ');
    expect(plain(second?.text ?? '')).toContain('✨ Розпізнано AI');
    expect(ai.requests).toHaveLength(1);
  });
});

describe('стенограма фази 5', () => {
  it('AI-текст, голос, навчання, алерт', async () => {
    let now = '2026-11-24T10:00:00Z';
    const ai = createFakeAiProvider({
      transcripts: ['таксі додому двісті десять'],
      replies: [
        reply({
          amount: '430',
          category: 'Продукти',
          merchant: 'АТБ',
          date: '2026-11-23',
          confidence: 0.94,
        }),
        reply({
          kind: 'transfer',
          amount: '1500',
          from: 'Monobank',
          to: 'Готівка',
          confidence: 0.9,
        }),
        reply({ amount: '210', category: 'Таксі', note: 'додому', confidence: 0.88 }),
      ],
    });
    const h = await createHarness({ ai, clock: () => now });
    await h.link();
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.taxi.id, amount: '1000' });
    await h.say('вчора в атб лишив 430');
    await h.click('✅ Зберегти');
    await h.say('з моно на готівку 1500');
    await h.click('✅ Зберегти');
    await h.voice('v-taxi', 3);
    await h.click('✅ Зберегти');
    await h.say('кава 65');
    await h.click('✏️ Змінити');
    await h.click('🏷 Категорія');
    await h.click('🍽️ Їжа ›');
    await h.click('Продукти');
    await h.click('✅ Зберегти');
    await h.say('каву 80');
    await h.click('✅ Зберегти');
    await h.say('/undo');
    now = '2026-11-24T16:30:00Z';
    await h.svc.transactions.create({
      householdId: h.hid,
      accountId: h.mono.id,
      type: 'expense',
      amount: '700',
      categoryId: h.taxi.id,
    });
    h.note('— (у web записано «Таксі 700 грн»; cron → /notify) —');
    await h.bot.notifier.drain();
    h.flush();
    expect(h.mem.repo.transactions.filter((t) => t.deletedAt === null)).toHaveLength(4);
    expect(h.mem.repo.transfers).toHaveLength(1);
    const file = process.env.BOT_TRANSCRIPT_FILE_P5;
    if (file) writeFileSync(file, `${h.transcript.join('\n\n')}\n`);
  });
});
