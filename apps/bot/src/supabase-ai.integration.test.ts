/**
 * Фаза 5 проти локального Supabase: AI-розбір (фейковий провайдер), журнал llm_calls,
 * навчання категорій, черга перевірок бюджетів і push-алерт у (фейковий) Telegram.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { type JsonCompletionRequest, ENTRY_PROMPT_VERSION, createFakeAiProvider } from '@crab/ai';
import { createFinanceServices } from '@crab/core';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createBot } from './bot.js';
import { createSupabaseBotBackend } from './supabase-backend.js';
import { createFakeTelegram } from './telegram.js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const jwtSecret = process.env.SUPABASE_JWT_SECRET;
const enabled = Boolean(url && anonKey && serviceKey && jwtSecret);

/** «Модель» відповідає Продуктами з АТБ; аліас категорії шукаємо в промпті. */
function atbReply(req: JsonCompletionRequest): string {
  const cat =
    req.user
      .split('\n')
      .find((l) => l.startsWith('c') && l.split(' | ')[1]?.endsWith('/ Продукти'))
      ?.split(' | ')[0] ?? null;
  return JSON.stringify({
    kind: 'expense',
    amount: '430',
    currency: null,
    date: null,
    category_id: cat,
    account_id: null,
    from_account_id: null,
    to_account_id: null,
    merchant: 'АТБ',
    note: null,
    confidence: 0.92,
  });
}

describe.skipIf(!enabled)('бот фази 5 + Supabase (інтеграція)', () => {
  it('AI-картка → «Зберегти» → llm_calls; навчання категорії; web-витрата → push-алерт', async () => {
    if (!url || !anonKey || !serviceKey || !jwtSecret) throw new Error('env');
    const admin: CrabSupabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });
    const email = `bot5-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    const web: CrabSupabaseClient = createClient(url, anonKey, { auth: { persistSession: false } });
    const signed = await web.auth.signInWithPassword({ email, password });
    if (signed.error) throw signed.error;
    const svc = createFinanceServices(createSupabaseFinanceRepository(web));
    const hid = await svc.households.create({ name: 'Бот-тест 5', displayName: 'Макс' });
    const mono = await svc.accounts.create({
      householdId: hid,
      name: 'Monobank',
      type: 'card',
      currency: 'UAH',
    });
    await svc.households.setDefaultAccount(hid, mono.id);
    const categories = await svc.categories.list(hid);
    const groceries = categories.find((c) => c.name === 'Продукти');
    const cafe = categories.find((c) => c.name === 'Кафе й ресторани');
    if (!groceries || !cafe) throw new Error('default categories');
    const link = await svc.telegram.createLink(hid, 'crab_test_bot');

    const tg = createFakeTelegram();
    const ai = createFakeAiProvider({ replies: [atbReply] });
    const bot = createBot({
      telegram: tg,
      ai,
      quietHours: false, // тест може йти вночі за Києвом
      backend: createSupabaseBotBackend({ url, anonKey, serviceRoleKey: serviceKey, jwtSecret }),
      logger: {
        error: (_m, e) => {
          throw e;
        },
      },
    });
    const tgUser = randomInt(1_000_000, 2_000_000_000);
    const chat = { id: tgUser, type: 'private' };
    let updateId = randomInt(1, 2 ** 40);
    const say = (text: string) =>
      bot.handleUpdate({
        update_id: ++updateId,
        message: {
          message_id: updateId % 1_000_000,
          date: Math.floor(Date.now() / 1000),
          chat,
          from: { id: tgUser, username: 'maksym' },
          text,
        },
      });
    const click = async (label: string) => {
      const m = [...tg.messages]
        .reverse()
        .find((x) => x.keyboard?.inline_keyboard.flat().some((b) => b.text === label));
      const b = m?.keyboard?.inline_keyboard.flat().find((x) => x.text === label);
      if (!m || !b) throw new Error(`no button ${label}`);
      await bot.handleUpdate({
        update_id: ++updateId,
        callback_query: {
          id: String(updateId),
          from: { id: tgUser },
          message: { message_id: m.messageId, date: 0, chat },
          data: b.callback_data,
        },
      });
    };
    await say(`/start ${link.token}`);

    // 1) AI-розбір: картка, і лише «Зберегти» записує
    await say('закинув 430 в атб на продукти для дому');
    const card = tg.last(tgUser)?.text ?? '';
    expect(card).toContain('✨ Розпізнано AI');
    expect(card).toContain('Продукти');
    expect((await svc.transactions.list({ householdId: hid })).items).toHaveLength(0);
    await click('✅ Зберегти');
    const saved = (await svc.transactions.list({ householdId: hid })).items;
    expect(saved.map((t) => [t.amount.amount, t.categoryId, t.merchant, t.source])).toEqual([
      [43000n, groceries.id, 'АТБ', 'telegram_text'],
    ]);
    const calls = await web
      .from('llm_calls')
      .select('purpose, provider, prompt_version, status, accepted, corrected')
      .eq('household_id', hid);
    expect(calls.data).toEqual([
      {
        purpose: 'parse_entry',
        provider: 'fake',
        prompt_version: ENTRY_PROMPT_VERSION,
        status: 'ok',
        accepted: true,
        corrected: false,
      },
    ]);

    // 2) навчання: «кава» → Продукти (простий запис — без AI)
    await say('кава 65');
    await click('✏️ Змінити');
    await click('🏷 Категорія');
    await click('🍽️ Їжа ›');
    await click('Продукти');
    await click('✅ Зберегти');
    expect(tg.last(tgUser)?.text).toContain('🧠 Запамʼятав: «кава»');
    const rules = await svc.categories.rules(hid);
    expect(rules.map((r) => [r.pattern, r.categoryId])).toEqual([['кава', groceries.id]]);
    await say('каву 80');
    expect(tg.last(tgUser)?.text).toContain('🧠 Категорія з вашого правила');
    await click('❌ Скасувати');
    expect((await svc.categories.rules(hid))[0]?.hits).toBe(0);

    // 3) web-витрата перетинає поріг → тригер ставить задачу → drain → push
    await svc.budgets.set({ householdId: hid, categoryId: cafe.id, amount: '1000' });
    await svc.transactions.create({
      householdId: hid,
      accountId: mono.id,
      type: 'expense',
      amount: '900',
      categoryId: cafe.id,
    });
    await bot.notifier.drain(100);
    expect(tg.last(tgUser)?.text).toContain('⚠️ Бюджет «Кафе й ресторани»: використано 90%');
    const before = tg.messages.length;
    await svc.transactions.create({
      householdId: hid,
      accountId: mono.id,
      type: 'expense',
      amount: '5',
      categoryId: cafe.id,
    });
    await bot.notifier.drain(100);
    expect(tg.messages.filter((m) => m.chatId === tgUser).length).toBe(
      tg.messages.slice(0, before).filter((m) => m.chatId === tgUser).length,
    ); // повтор того ж дня — тиша

    // 4) вимкнені алерти → не отримувач
    await svc.households.setBudgetNotifications(hid, false);
    const recipients = await admin.rpc('bot_budget_recipients', { p_household_id: hid });
    expect(recipients.data).toEqual([]);
  });
});
