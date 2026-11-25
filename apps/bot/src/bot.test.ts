import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHAT, NOW, TG_USER, createHarness, plain } from './harness.test-utils.js';
import { mintUserJwt } from './supabase-backend.js';
import { createWebhookHandler } from './server.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';

describe('привʼязка', () => {
  it('без привʼязки — інструкція; недійсний токен — помилка; валідний — привʼязано', async () => {
    const h = await createHarness();
    expect((await h.say('кава 65'))?.text).toContain('Налаштування → Telegram');
    expect((await h.say('/start deadbeef'))?.text).toContain('недійсне або прострочене');
    await h.link();
    expect(h.tg.last(CHAT)?.text).toContain('✅ Telegram привʼязано');
    expect((await h.svc.telegram.current())?.username).toBe('maksym');
    expect((await h.say('/help'))?.text).toContain('/undo');
  });
});

describe('введення витрат', () => {
  it('«кава 65» → картка → Зберегти: telegram_text, raw_input, ідемпотентність', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('кава 65');
    expect(card?.text).toContain('🧾 Витрата · 65 грн');
    expect(card?.text).toContain('Кафе й ресторани');
    expect(card?.text).toContain('Рахунок: Monobank');
    expect(card?.text).toContain('Дата: сьогодні, 24.11.2026');
    expect(h.buttons(card)).toEqual(['✅ Зберегти', '✏️ Змінити', '❌ Скасувати']);
    expect(h.mem.repo.transactions).toHaveLength(0); // до «Зберегти» нічого не пишемо
    const saved = await h.click('✅ Зберегти');
    expect(saved?.text).toMatch(/^✅ Збережено/);
    expect(h.buttons(saved)).toEqual([]);
    const [tx] = h.mem.repo.transactions;
    expect(tx).toMatchObject({
      type: 'expense',
      source: 'telegram_text',
      categoryId: h.cafe.id,
      accountId: h.mono.id,
      note: 'кава',
    });
    expect(tx?.amount.amount).toBe(6500n);
    expect(Date.parse(tx?.occurredAt ?? '')).toBe(Date.parse(NOW));
    // повторне натискання не створює дубль
    const draftId = h.mem.drafts.all[0]?.id ?? '';
    await h.bot.handleUpdate({
      update_id: 999,
      callback_query: {
        id: 'x',
        from: { id: TG_USER },
        message: {
          message_id: saved?.messageId ?? 0,
          date: 0,
          chat: { id: CHAT, type: 'private' },
        },
        data: `d:${draftId}:s`,
      },
    });
    expect(h.mem.repo.transactions).toHaveLength(1);
    expect(h.tg.answers.at(-1)?.text).toBe('Вже збережено.');
  });

  it('повторна доставка того самого update_id ігнорується', async () => {
    const h = await createHarness();
    await h.link();
    const before = h.tg.messages.length;
    await h.say('кава 65', { updateId: 5000 });
    await h.say('кава 65', { updateId: 5000 });
    expect(h.tg.messages.length).toBe(before + 1);
  });

  it('«Змінити»: сума текстом, рахунок кнопкою, дата', async () => {
    const h = await createHarness();
    await h.link();
    await h.say('таксі 240');
    await h.click('✏️ Змінити');
    const prompt = await h.click('💵 Сума');
    expect(prompt?.text).toContain('Надішліть нову суму');
    await h.say('2,5к');
    expect(
      plain(h.tg.messages.find((m) => m.messageId === prompt?.messageId)?.text ?? ''),
    ).toContain('🧾 Витрата · 2 500 грн');
    await h.click('✏️ Змінити');
    await h.click('💳 Рахунок');
    await h.click('Готівка');
    await h.click('✏️ Змінити');
    await h.click('📅 Дата');
    const card = await h.click('Вчора');
    expect(card?.text).toContain('Дата: вчора, 23.11.2026');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions[0]).toMatchObject({
      accountId: h.cash.id,
      localDate: '2026-11-23',
      categoryId: h.taxi.id,
    });
    expect(h.mem.repo.transactions[0]?.amount.amount).toBe(250000n);
  });

  it('категорія кнопками: батьківська → дочірня; тип «дохід»', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('щось 100');
    expect(card?.text).toContain('Категорія: без категорії');
    await h.click('✏️ Змінити');
    await h.click('🏷 Категорія');
    await h.click('🍽️ Їжа ›');
    await h.click('Продукти');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions[0]?.categoryId).toBe(h.groceries.id);

    await h.say('бонус 500');
    await h.click('✏️ Змінити');
    await h.click('🔄 Це дохід');
    await h.click('🏷 Категорія');
    await h.click('💼 Зарплата');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions[1]).toMatchObject({ type: 'income', categoryId: h.salary.id });
  });

  it('«обід 1,250» — бот перепитує суму кнопками', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('обід 1,250');
    expect(card?.text).toContain('неоднозначна');
    expect(h.buttons(card)).toEqual(['1 250 грн', '1,25 грн', '❌ Скасувати']);
    await h.click('1,25 грн');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions[0]?.amount.amount).toBe(125n);
  });

  it('«продукти 1к» — тисячі; «Скасувати» нічого не зберігає', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('продукти 1к');
    expect(card?.text).toContain('1 000 грн');
    const closed = await h.click('❌ Скасувати');
    expect(closed?.text).toContain('❌ Скасовано');
    expect(h.mem.repo.transactions).toHaveLength(0);
    await h.say('кава 40');
    expect((await h.say('/cancel'))?.text).toBe('Чернетку скасовано.');
    expect(h.mem.repo.transactions).toHaveLength(0);
  });

  it('валюта без рахунку в ній — попередження без кнопки «Зберегти»', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('кава €5');
    expect(card?.text).toContain('сума в EUR, а рахунок у UAH');
    expect(h.buttons(card)).not.toContain('✅ Зберегти');
  });

  it('немає курсу НБУ → бот питає курс і зберігає з ним', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('кава $5');
    expect(card?.text).toContain('Рахунок: Долари (USD)');
    const asked = await h.click('✅ Зберегти');
    expect(asked?.text).toContain('скільки UAH за 1 USD');
    await h.say('41,5');
    const tx = h.mem.repo.transactions[0];
    expect(tx?.amount.amount).toBe(500n);
    expect(tx?.baseAmount.amount).toBe(20750n);
    expect(tx?.fxRate).toBe('41.5');
  });

  it('попередження бюджету після збереження', async () => {
    const h = await createHarness();
    await h.link();
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.food.id, amount: '100' });
    await h.say('кава 90');
    const saved = await h.click('✅ Зберегти');
    expect(saved?.text).toContain('⚠️ Бюджет «Їжа»: використано 90%');
  });
});

describe('перекази', () => {
  it('«переказ 2000 моно → готівка» і сценарій 4', async () => {
    const h = await createHarness();
    await h.link();
    const card = await h.say('переказ 2000 моно → готівка');
    expect(card?.text).toContain('🔁 Переказ · 2 000 грн');
    expect(card?.text).toContain('З рахунку: Monobank');
    expect(card?.text).toContain('На рахунок: Готівка');
    await h.click('✅ Зберегти');
    await h.say('перекинув 5000 з картки на накопичувальний');
    await h.click('✅ Зберегти');
    expect(
      h.mem.repo.transfers.map((t) => [
        t.fromAccountId,
        t.toAccountId,
        t.fromAmount.amount,
        t.source,
      ]),
    ).toEqual([
      [h.mono.id, h.cash.id, 200000n, 'telegram_text'],
      [h.mono.id, h.savings.id, 500000n, 'telegram_text'],
    ]);
  });

  it('переказ без рахунку-джерела бере рахунок за замовчуванням; зміна «На рахунок»', async () => {
    const h = await createHarness();
    await h.link();
    await h.svc.households.setDefaultAccount(h.hid, h.cash.id);
    await h.say('переказ 300 на накопичувальний');
    await h.click('✏️ Змінити');
    await h.click('На рахунок');
    await h.click('Monobank');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transfers[0]).toMatchObject({
      fromAccountId: h.cash.id,
      toAccountId: h.mono.id,
    });
  });
});

describe('команди', () => {
  it('/undo скасовує останній запис — і переказ; повторний /undo повертає його', async () => {
    const h = await createHarness();
    await h.link();
    expect((await h.say('/undo'))?.text).toContain('Немає що скасовувати');
    await h.say('кава 65');
    await h.click('✅ Зберегти');
    expect((await h.say('/undo'))?.text).toContain('↩️ Скасовано: витрата 65 грн (кава)');
    await h.say('переказ 100 моно → готівка');
    await h.click('✅ Зберегти');
    expect((await h.say('/undo'))?.text).toContain(
      '↩️ Скасовано: переказ 100 грн (Monobank → Готівка)',
    );
    expect(h.mem.repo.transfers[0]?.deletedAt).not.toBeNull();
    expect((await h.say('/undo'))?.text).toContain('↩️ Відновлено: переказ 100 грн');
    expect(h.mem.repo.transfers[0]?.deletedAt).toBeNull();
  });

  it('/today і /month', async () => {
    const h = await createHarness();
    await h.link();
    expect((await h.say('/today'))?.text).toContain('записів ще немає');
    await h.svc.budgets.set({
      householdId: h.hid,
      categoryId: null,
      amount: '10к'.replace('к', '000'),
    });
    await h.say('кава 65');
    await h.click('✅ Зберегти');
    await h.say('зарплата +35к');
    await h.click('✅ Зберегти');
    const today = await h.say('/today');
    expect(today?.text).toContain('−65 грн — Кафе й ресторани · кава');
    expect(today?.text).toContain('+35 000 грн — Зарплата');
    const month = await h.say('/month');
    expect(month?.text).toContain('📊 Листопад 2026');
    expect(month?.text).toContain('Доходи: 35 000 грн');
    expect(month?.text).toContain('✅ Загальний: 65 грн з 10 000 грн');
  });

  it('/account задає рахунок за замовчуванням', async () => {
    const h = await createHarness();
    await h.link();
    await h.say('/account');
    const done = await h.click('Готівка');
    expect(done?.text).toContain('Рахунок за замовчуванням: Готівка');
    expect((await h.svc.households.settings(h.hid)).defaultAccountId).toBe(h.cash.id);
    expect((await h.say('кава 10'))?.text).toContain('Рахунок: Готівка');
  });

  it('/household перемикає поточний household (спільний із web)', async () => {
    const h = await createHarness();
    await h.link();
    const other = await h.svc.households.create({ name: 'Дача', displayName: 'Макс' });
    await h.svc.households.switchTo(h.hid);
    const list = await h.say('/household');
    expect(list?.text).toContain('Поточний household: Сімʼя');
    await h.click('Дача');
    expect((await h.svc.households.current())?.id).toBe(other);
  });
});

describe('інфраструктура', () => {
  it('JWT сесії: HS256, role=authenticated, crab_channel=telegram', async () => {
    const jwt = await mintUserJwt('u-1', 'secret', 300, 1_000);
    const [header = '', payload = '', sig = ''] = jwt.split('.');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString())).toEqual({
      sub: 'u-1',
      role: 'authenticated',
      aud: 'authenticated',
      iat: 1000,
      exp: 1300,
      crab_channel: 'telegram',
    });
    expect(sig).toBe(
      createHmac('sha256', 'secret').update(`${header}.${payload}`).digest('base64url'),
    );
  });

  it('webhook: секрет обовʼязковий, валідний апдейт → 200', async () => {
    const h = await createHarness();
    const server = createServer(
      (req, res) => void createWebhookHandler(h.bot, { secret: 's3cret' })(req, res),
    );
    await new Promise<void>((r) => server.listen(0, r));
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/telegram/webhook`;
    const body = JSON.stringify({
      update_id: 1,
      message: {
        message_id: 1,
        date: 0,
        chat: { id: CHAT, type: 'private' },
        from: { id: 1 },
        text: '/help',
      },
    });
    try {
      expect((await fetch(url, { method: 'POST', body })).status).toBe(401);
      expect(
        (
          await fetch(url, {
            method: 'POST',
            body,
            headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await fetch(url, {
            method: 'POST',
            body: '{',
            headers: { 'x-telegram-bot-api-secret-token': 's3cret' },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await fetch(url, {
            method: 'POST',
            body,
            headers: { 'x-telegram-bot-api-secret-token': 's3cret' },
          })
        ).status,
      ).toBe(200);
      expect(h.tg.last(CHAT)?.text).toContain('Налаштування → Telegram');
    } finally {
      server.close();
    }
  });
});

describe('зразок діалогу (стенограма для документації)', () => {
  it('повний сценарій', async () => {
    const h = await createHarness();
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.food.id, amount: '3000' });
    await h.say('кава 65');
    await h.link();
    await h.say('кава 65');
    await h.click('✅ Зберегти');
    await h.say('продукти 1,250 вчора');
    await h.click('1 250 грн');
    await h.click('✏️ Змінити');
    await h.click('💳 Рахунок');
    await h.click('Готівка');
    await h.click('✅ Зберегти');
    await h.say('переказ 2000 моно → накопичувальний');
    await h.click('✅ Зберегти');
    await h.say('кава $4');
    await h.click('✅ Зберегти');
    await h.say('41,3');
    await h.say('/undo');
    await h.say('/today');
    await h.say('/month');
    expect(h.mem.repo.transactions.filter((t) => t.deletedAt === null)).toHaveLength(2);
    expect(h.mem.repo.transfers).toHaveLength(1);
    const file = process.env.BOT_TRANSCRIPT_FILE;
    if (file) writeFileSync(file, `${h.transcript.join('\n\n')}\n`);
  });
});
