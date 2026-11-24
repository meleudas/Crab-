/**
 * Бот проти локального Supabase (фейковий Telegram, справжні RLS/RPC).
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET.
 */
import { randomInt, randomUUID } from 'node:crypto';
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

describe.skipIf(!enabled)('бот + Supabase (інтеграція)', () => {
  it('привʼязка → витрата → переказ → /undo; дедуплікація апдейтів; audit channel = telegram', async () => {
    if (!url || !anonKey || !serviceKey || !jwtSecret) throw new Error('env');
    const admin: CrabSupabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });
    const email = `bot-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    const web: CrabSupabaseClient = createClient(url, anonKey, { auth: { persistSession: false } });
    const signed = await web.auth.signInWithPassword({ email, password });
    if (signed.error) throw signed.error;
    const svc = createFinanceServices(createSupabaseFinanceRepository(web));
    const hid = await svc.households.create({ name: 'Бот-тест', displayName: 'Макс' });
    const mono = await svc.accounts.create({
      householdId: hid,
      name: 'Monobank',
      type: 'card',
      currency: 'UAH',
    });
    const cash = await svc.accounts.create({
      householdId: hid,
      name: 'Готівка',
      type: 'cash',
      currency: 'UAH',
    });
    await svc.households.setDefaultAccount(hid, mono.id);
    const link = await svc.telegram.createLink(hid, 'crab_test_bot');

    const tg = createFakeTelegram();
    const bot = createBot({
      telegram: tg,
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
    const say = (text: string, id = ++updateId) =>
      bot.handleUpdate({
        update_id: id,
        message: {
          message_id: id % 1_000_000,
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
    expect(tg.last(tgUser)?.text).toContain('привʼязано');
    expect((await svc.telegram.current())?.username).toBe('maksym');
    await say(`/start ${link.token}`); // токен одноразовий
    expect(tg.last(tgUser)?.text).toContain('недійсне');

    const dup = ++updateId;
    await say('кава 65', dup);
    await say('кава 65', dup); // повторна доставка
    expect(tg.messages.filter((m) => m.text.includes('🧾 Витрата'))).toHaveLength(1);
    expect(tg.last(tgUser)?.text).toContain('Рахунок: Monobank');
    await click('✅ Зберегти');
    expect(tg.last(tgUser)?.text).toMatch(/^✅ Збережено/);

    const { data: rows } = await web
      .from('transactions')
      .select('source, raw_input, amount_minor, idempotency_key, id')
      .eq('household_id', hid);
    expect(rows).toHaveLength(1);
    expect(rows?.[0]).toMatchObject({
      source: 'telegram_text',
      raw_input: 'кава 65',
      amount_minor: 6500,
    });
    expect(rows?.[0]?.idempotency_key).toMatch(/^tg:draft:\d+$/);
    const audit = await admin
      .from('audit_log')
      .select('channel')
      .eq('entity_id', rows?.[0]?.id ?? '');
    expect(audit.data?.map((a) => a.channel)).toContain('telegram');

    await say('переказ 500 моно → готівка');
    await click('✅ Зберегти');
    const transfers = await svc.transfers.list({ householdId: hid });
    expect(
      transfers.items.map((t) => [t.fromAccountId, t.toAccountId, t.fromAmount.amount, t.source]),
    ).toEqual([[mono.id, cash.id, 50000n, 'telegram_text']]);
    await say('/undo');
    expect(tg.last(tgUser)?.text).toContain('Скасовано: переказ');
    expect((await svc.transfers.list({ householdId: hid })).items).toHaveLength(0);
    await say('/undo'); // undo — теж дія: повторний /undo повертає переказ
    expect(tg.last(tgUser)?.text).toContain('Відновлено: переказ');
    expect((await svc.transfers.list({ householdId: hid })).items).toHaveLength(1);

    // чужий Telegram не бачить нічого
    await bot.handleUpdate({
      update_id: ++updateId,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: 42, type: 'private' },
        from: { id: 42 },
        text: '/today',
      },
    });
    expect(tg.last(42)?.text).toContain('Налаштування → Telegram');
  });
});
