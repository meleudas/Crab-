/**
 * Фаза 7 проти локального Supabase: розклад платежів (bot_run_schedules) → задача recurring_due →
 * нагадування з кнопками → «Записати» / «Пропустити»; зміна ціни → push один раз; дайджест.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { addDays, createFinanceServices, today } from '@crab/core';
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

/** Найближча неділя (або сьогодні) о 19:30 за Києвом. */
function sundayEvening(): string {
  const d = new Date();
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Kyiv',
    weekday: 'short',
  }).format(d);
  const idx = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(day);
  const date = addDays(today('Europe/Kyiv'), (7 - idx) % 7);
  return `${date}T19:30:00+02:00`;
}

describe.skipIf(!enabled)('бот фази 7 + Supabase (інтеграція)', () => {
  it('нагадування «Записати»/«Пропустити», зміна ціни, дайджест', async () => {
    if (!url || !anonKey || !serviceKey || !jwtSecret) throw new Error('env');
    const admin: CrabSupabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });
    const email = `bot7-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    const web: CrabSupabaseClient = createClient(url, anonKey, { auth: { persistSession: false } });
    const signed = await web.auth.signInWithPassword({ email, password });
    if (signed.error) throw signed.error;
    const svc = createFinanceServices(createSupabaseFinanceRepository(web));
    const hid = await svc.households.create({ name: 'Бот-тест 7', displayName: 'Макс' });
    const mono = await svc.accounts.create({
      householdId: hid,
      name: 'Monobank',
      type: 'card',
      currency: 'UAH',
    });
    const subs = (await svc.categories.create({ householdId: hid, name: 'Підписки-7' })).id;
    const link = await svc.telegram.createLink(hid, 'crab_test_bot');
    const day = today('Europe/Kyiv');

    const tg = createFakeTelegram();
    const backend = createSupabaseBotBackend({
      url,
      anonKey,
      serviceRoleKey: serviceKey,
      jwtSecret,
    });
    const bot = createBot({
      telegram: tg,
      backend,
      quietHours: false,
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
    const mine = () => tg.messages.filter((m) => m.chatId === tgUser);
    const click = async (label: string) => {
      const m = [...mine()]
        .reverse()
        .find((x) => x.keyboard?.inline_keyboard.flat().some((b) => b.text === label));
      const b = m?.keyboard?.inline_keyboard.flat().find((x) => x.text === label);
      if (!m || !b) throw new Error(`no button ${label}`);
      expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
      await bot.handleUpdate({
        update_id: ++updateId,
        callback_query: {
          id: String(updateId),
          from: { id: tgUser },
          message: { message_id: m.messageId, date: 0, chat, text: m.text },
          data: b.callback_data,
        },
      });
      return tg.messages.find((x) => x.messageId === m.messageId);
    };
    await say(`/start ${link.token}`);

    // 1) платежі на сьогодні → розклад → нагадування
    await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: mono.id,
      categoryId: subs,
      frequency: 'monthly',
      startDate: day,
    });
    await svc.recurring.create({
      householdId: hid,
      name: 'Спортзал',
      amount: '700',
      accountId: mono.id,
      frequency: 'weekly',
      startDate: day,
    });
    await bot.notifier.drain(100, { schedules: true });
    const reminders = mine().filter((m) => m.text.startsWith('🔔'));
    expect(reminders.map((m) => m.text.split(' — ')[0]).sort()).toEqual([
      '🔔 Платіж «Netflix»',
      '🔔 Платіж «Спортзал»',
    ]);
    const recorded = await click('✅ Записати');
    expect(recorded?.text).toMatch(/^✅ Записано: (Netflix|Спортзал)/);
    const skipped = await click('⏭ Пропустити');
    expect(skipped?.text).toContain('⏭ Пропущено');
    expect(await svc.recurring.pending(hid)).toEqual([]);
    const txs = (await svc.transactions.list({ householdId: hid })).items;
    expect(txs.filter((t) => t.source === 'recurring')).toHaveLength(1);
    // повторне натискання — без дубля
    await click('✅ Записати').catch(() => undefined);
    expect(
      (await svc.transactions.list({ householdId: hid })).items.filter(
        (t) => t.source === 'recurring',
      ),
    ).toHaveLength(1);

    // 2) зміна ціни підписки → push один раз → «Оновити суму»
    await svc.recurring.create({
      householdId: hid,
      name: 'Spotify',
      amount: '189',
      accountId: mono.id,
      categoryId: subs,
      merchant: 'Spotify',
      frequency: 'monthly',
      startDate: addDays(day, 20),
    });
    for (const [offset, amount] of [
      [-91, '189'],
      [-61, '189'],
      [-30, '189'],
      [0, '219'],
    ] as const)
      await svc.transactions.create({
        householdId: hid,
        accountId: mono.id,
        type: 'expense',
        amount,
        merchant: 'Spotify',
        categoryId: subs,
        localDate: addDays(day, offset),
      });
    await bot.notifier.drain(100);
    await bot.notifier.drain(100);
    const pushes = mine().filter((m) => m.text.includes('подорожчала'));
    expect(pushes).toHaveLength(1);
    const updated = await click('🔄 Оновити суму');
    expect(updated?.text).toContain('✅ Суму «Spotify» оновлено');
    expect((await svc.recurring.list(hid)).find((p) => p.name === 'Spotify')?.amount.amount).toBe(
      21_900n,
    );

    // 3) дайджест у неділю ввечері (розклад із заданим моментом)
    const { error } = await admin.rpc('bot_run_schedules', { p_now: sundayEvening() });
    if (error) throw new Error(error.message);
    await bot.notifier.drain(100);
    const digest = mine().find((m) => m.text.startsWith('📅 Тиждень'));
    const digestText = (digest?.text ?? '').replace(/\u00a0/g, ' ');
    expect(digest?.text).toContain('Витрати:');
    expect(digest?.text).toContain('Платежі наступного тижня:');
    expect(digestText).toContain('• Spotify: 189 грн → 219 грн');
  });
});
