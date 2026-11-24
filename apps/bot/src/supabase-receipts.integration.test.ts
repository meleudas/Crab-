/**
 * Фаза 6 проти локального Supabase (зі Storage): фото чека → приватний бакет → розбір
 * (фейковий vision-провайдер) → картка → кілька транзакцій за категоріями; дубль; /undo;
 * скасування видаляє фото; денний ліміт AI; тихі години відкладають задачу алертів.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_JWT_SECRET.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { type JsonCompletionRequest, createFakeAiProvider } from '@crab/ai';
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

function receiptReply(req: JsonCompletionRequest): string {
  const alias = (name: string) =>
    req.user
      .split('\n')
      .find((l) => l.split(' | ')[1]?.endsWith(`/ ${name}`))
      ?.split(' | ')[0] ?? null;
  return JSON.stringify({
    is_receipt: true,
    merchant: 'АТБ',
    date: null,
    currency: 'UAH',
    total: '245.52',
    fiscal_number: '3000123456',
    items: [
      {
        name: 'Молоко',
        quantity: '2',
        amount: '80.00',
        category_id: alias('Продукти'),
        uncertain: false,
      },
      {
        name: 'Знижка',
        quantity: null,
        amount: '-5.00',
        category_id: alias('Продукти'),
        uncertain: false,
      },
      {
        name: 'Кава',
        quantity: null,
        amount: '30.50',
        category_id: alias('Кафе й ресторани'),
        uncertain: false,
      },
      {
        name: 'Порошок',
        quantity: null,
        amount: '140.00',
        category_id: alias('Побутові товари'),
        uncertain: false,
      },
    ],
    uncertain_fields: ['date'],
    confidence: 0.9,
  });
}

describe.skipIf(!enabled)('бот фази 6 + Supabase (інтеграція)', () => {
  it('чек → Storage → картка → 3 транзакції; дубль; /undo; скасування; ліміт AI; тихі години', async () => {
    if (!url || !anonKey || !serviceKey || !jwtSecret) throw new Error('env');
    const admin: CrabSupabaseClient = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });
    const email = `bot6-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw created.error;
    const web: CrabSupabaseClient = createClient(url, anonKey, { auth: { persistSession: false } });
    const signed = await web.auth.signInWithPassword({ email, password });
    if (signed.error) throw signed.error;
    const svc = createFinanceServices(createSupabaseFinanceRepository(web));
    const hid = await svc.households.create({ name: 'Бот-тест 6', displayName: 'Макс' });
    const mono = await svc.accounts.create({
      householdId: hid,
      name: 'Monobank',
      type: 'card',
      currency: 'UAH',
    });
    await svc.households.setDefaultAccount(hid, mono.id);
    const categories = await svc.categories.list(hid);
    const id = (name: string) => categories.find((c) => c.name === name)?.id;
    const link = await svc.telegram.createLink(hid, 'crab_test_bot');

    const tg = createFakeTelegram();
    const ai = createFakeAiProvider({ replies: [receiptReply, receiptReply, receiptReply] });
    const backend = createSupabaseBotBackend({
      url,
      anonKey,
      serviceRoleKey: serviceKey,
      jwtSecret,
    });
    const bot = createBot({
      telegram: tg,
      ai,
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
    const send = (extra: Record<string, unknown>) =>
      bot.handleUpdate({
        update_id: ++updateId,
        message: {
          message_id: updateId % 1_000_000,
          date: Math.floor(Date.now() / 1000),
          chat,
          from: { id: tgUser, username: 'maksym' },
          ...extra,
        },
      });
    const photo = (fileId: string, bytes: Uint8Array) => {
      tg.files.set(fileId, bytes);
      return send({
        photo: [{ file_id: fileId, file_size: bytes.byteLength, width: 800, height: 1400 }],
      });
    };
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
    await send({ text: `/start ${link.token}` });

    // 1) фото → приватний бакет → картка з групами
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe0,
      ...randomUUID()
        .split('')
        .map((c) => c.charCodeAt(0)),
    ]);
    await photo('ph1', jpeg);
    const card = (tg.last(tgUser)?.text ?? '').replace(/[\u00a0\u202f]/g, ' ');
    expect(card).toContain('🧾 Чек · АТБ · 245,52 грн');
    expect(card).toContain('Побутові товари — 140,02 грн');
    expect(card).toContain('⚠️ Потребує уточнення: дату');
    const [receipt] = await svc.receipts.list(hid);
    if (!receipt?.storagePath) throw new Error('receipt');
    expect(receipt.status).toBe('parsed');
    expect(receipt.items).toHaveLength(4);
    const stored = await web.storage.from('receipts').download(receipt.storagePath);
    if (!stored.data) throw stored.error;
    expect(new Uint8Array(await stored.data.arrayBuffer())).toEqual(jpeg);
    const signedUrl = await svc.receipts.imageUrl(receipt.storagePath);
    expect(signedUrl).toContain('/storage/v1/object/sign/receipts/');
    // без входу фото недоступне
    const anon: CrabSupabaseClient = createClient(url, anonKey, {
      auth: { persistSession: false },
    });
    expect(
      (await anon.storage.from('receipts').download(receipt.storagePath)).error,
    ).not.toBeNull();

    // 2) «Зберегти» → 3 транзакції з receipt_id
    await click('✅ Зберегти');
    expect(tg.last(tgUser)?.text).toContain('✅ Чек збережено: 3 записи');
    const txs = (await svc.transactions.list({ householdId: hid })).items;
    expect(
      txs
        .map((t) => [t.categoryId, t.amount.amount, t.source, t.receiptId])
        .sort((a, b) => Number((a[1] as bigint) - (b[1] as bigint))),
    ).toEqual([
      [id('Кафе й ресторани'), 3050n, 'receipt', receipt.id],
      [id('Продукти'), 7500n, 'receipt', receipt.id],
      [id('Побутові товари'), 14002n, 'receipt', receipt.id],
    ]);
    const calls = await web
      .from('llm_calls')
      .select('purpose, accepted, corrected')
      .eq('household_id', hid);
    expect(calls.data).toEqual([{ purpose: 'parse_receipt', accepted: true, corrected: false }]);

    // 3) те саме фото ще раз → попередження про дубль; скасувати → фото видалено
    await photo('ph2', jpeg);
    expect(tg.last(tgUser)?.text).toContain('(те саме фото)');
    const dup = (await svc.receipts.list(hid)).find((r) => r.id !== receipt.id);
    if (!dup?.storagePath) throw new Error('dup');
    await click('❌ Скасувати');
    expect((await svc.receipts.get(dup.id))?.status).toBe('discarded');
    expect((await web.storage.from('receipts').download(dup.storagePath)).error).not.toBeNull();

    // 4) /undo скасовує весь чек
    await send({ text: '/undo' });
    expect(tg.last(tgUser)?.text).toContain('↩️ Скасовано: чек АТБ');
    expect((await svc.transactions.list({ householdId: hid })).items).toHaveLength(0);

    // 5) денний ліміт: 0 $ → фото не розбираємо
    expect((await svc.households.aiUsage(hid)).spentUsd).toBeGreaterThan(0);
    await svc.households.setAiDailyLimit(hid, 0);
    const before = ai.requests.length;
    await photo('ph3', jpeg);
    expect(tg.last(tgUser)?.text).toContain('Денний ліміт витрат на AI');
    expect(ai.requests.length).toBe(before);

    // 6) тихі години: задачу відкладено (не витрачає спробу), до 08:00 її не видно
    await svc.budgets.set({ householdId: hid, categoryId: id('Продукти') ?? null, amount: '100' });
    await svc.transactions.create({
      householdId: hid,
      accountId: mono.id,
      type: 'expense',
      amount: '95',
      categoryId: id('Продукти') ?? null,
    });
    const jobs = (await backend.claimBudgetJobs(100)).filter((j) => j.householdId === hid);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.timeZone).toBe('Europe/Kyiv');
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await backend.deferJob(jobs[0]?.id ?? '', until);
    expect((await backend.claimBudgetJobs(100)).filter((j) => j.householdId === hid)).toHaveLength(
      0,
    );
  });
});
