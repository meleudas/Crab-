/**
 * Фаза 8 проти локального Supabase: «SQL-перевірка» 5 основних графіків (дашборд проти незалежних
 * сум із сирих рядків таблиць), RLS учасника, експорт понад ліміт PostgREST (1000 рядків) і
 * Realtime-події з урахуванням RLS. Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY /
 * SUPABASE_SERVICE_ROLE_KEY.
 */
import { randomUUID } from 'node:crypto';
import { type FinanceServices, createFinanceServices, unzipStore } from '@crab/core';
import { REALTIME_SUBSCRIBE_STATES, createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSupabaseLiveUpdates } from './realtime.js';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from './repository.js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = Boolean(url && anonKey && serviceKey);
const realtime = enabled && process.env.SUPABASE_REALTIME !== '0';

async function signedInClient(): Promise<{ client: CrabSupabaseClient; userId: string }> {
  if (!url || !anonKey || !serviceKey) throw new Error('env');
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const email = `it8-${randomUUID()}@example.test`;
  const password = `pw-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  const client: CrabSupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error) throw signed.error;
  return { client, userId: signed.data.user.id };
}

interface RawTx {
  type: 'expense' | 'income';
  base_amount_minor: number;
  local_date: string;
  category_id: string | null;
  merchant: string | null;
  is_shared: boolean;
  user_id: string;
  account_id: string;
  amount_minor: number;
}

const sum = (rows: readonly RawTx[]) => rows.reduce((a, r) => a + BigInt(r.base_amount_minor), 0n);

describe.skipIf(!enabled)('Фаза 8: аналітика, експорт, Realtime (інтеграція)', () => {
  let admin: CrabSupabaseClient;
  let owner: { client: CrabSupabaseClient; userId: string };
  let member: { client: CrabSupabaseClient; userId: string };
  let svc: FinanceServices;
  let memberSvc: FinanceServices;
  let stranger: FinanceServices;
  let hid: string;
  let cardId: string;
  let cashId: string;
  const cats = { food: '', groceries: '', cafe: '', salary: '' };
  let raw: RawTx[] = [];

  beforeAll(async () => {
    if (!url || !serviceKey) throw new Error('env');
    admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    owner = await signedInClient();
    member = await signedInClient();
    svc = createFinanceServices(createSupabaseFinanceRepository(owner.client));
    memberSvc = createFinanceServices(createSupabaseFinanceRepository(member.client));
    stranger = createFinanceServices(
      createSupabaseFinanceRepository((await signedInClient()).client),
    );
    hid = await svc.households.create({ name: 'Фаза 8', displayName: 'Власник' });
    const { token } = await svc.households.invite(hid);
    await memberSvc.households.acceptInvite(token, 'Учасник');
    cardId = (
      await svc.accounts.create({
        householdId: hid,
        name: 'Картка',
        type: 'card',
        currency: 'UAH',
        openingBalance: '20000',
      })
    ).id;
    cashId = (
      await svc.accounts.create({
        householdId: hid,
        name: 'Готівка',
        type: 'cash',
        currency: 'UAH',
        openingBalance: '1500',
      })
    ).id;
    const food = await svc.categories.create({ householdId: hid, name: 'Т8 Харчі' });
    cats.food = food.id;
    cats.groceries = (
      await svc.categories.create({ householdId: hid, name: 'Т8 Бакалія', parentId: food.id })
    ).id;
    cats.cafe = (await svc.categories.create({ householdId: hid, name: 'Т8 Ресторани' })).id;
    cats.salary = (
      await svc.categories.create({ householdId: hid, name: 'Т8 Премія', kind: 'income' })
    ).id;

    const add = (
      s: FinanceServices,
      type: 'expense' | 'income',
      amount: string,
      localDate: string,
      categoryId: string | null,
      merchant: string | null = null,
      extra: { isShared?: boolean; accountId?: string } = {},
    ) =>
      s.transactions.create({
        householdId: hid,
        accountId: extra.accountId ?? cardId,
        type,
        amount,
        localDate,
        categoryId,
        merchant,
        ...(extra.isShared === undefined ? {} : { isShared: extra.isShared }),
      });
    // вересень (попередній) і жовтень (обраний), плюс рік тому
    await add(svc, 'expense', '700', '2025-10-12', cats.groceries, 'Сільпо');
    await add(svc, 'income', '40000', '2026-09-05', cats.salary);
    await add(svc, 'expense', '1100', '2026-09-03', cats.groceries, 'АТБ');
    await add(svc, 'expense', '450', '2026-09-18', cats.cafe, 'Пузата Хата');
    await add(svc, 'income', '42000', '2026-10-05', cats.salary);
    await add(svc, 'expense', '1234.56', '2026-10-01', cats.groceries, 'Сільпо');
    await add(svc, 'expense', '310.10', '2026-10-03', cats.food, ' сільпо ');
    await add(svc, 'expense', '990', '2026-10-15', cats.cafe, 'Пузата Хата', {
      accountId: cashId,
    });
    await add(svc, 'expense', '5000', '2026-10-20', null, 'Ювелір', { isShared: false });
    await add(memberSvc, 'expense', '640', '2026-10-21', cats.cafe, 'Кава', {
      isShared: false,
    });
    await add(memberSvc, 'expense', '820', '2026-10-22', cats.groceries, 'АТБ');
    await svc.transfers.create({
      householdId: hid,
      fromAccountId: cardId,
      toAccountId: cashId,
      amount: '2000',
      localDate: '2026-10-10',
    });

    const { data, error } = await admin
      .from('transactions')
      .select(
        'type, base_amount_minor, local_date, category_id, merchant, is_shared, user_id, account_id, amount_minor',
      )
      .eq('household_id', hid)
      .is('deleted_at', null);
    if (error) throw new Error(error.message);
    raw = data;
  });

  const inMonth = (r: RawTx, key: string) => r.local_date.startsWith(key);

  it('5 графіків = SQL-перевірка: cashflow, структура, по днях, net worth, MoM/YoY', async () => {
    const d = await svc.analytics.dashboard({ householdId: hid, monthKey: '2026-10' });
    expect(d.missingRates).toBe(0);

    // 1. Cashflow за 12 місяців
    expect(d.cashflow).toHaveLength(12);
    for (const p of d.cashflow) {
      const rows = raw.filter((r) => inMonth(r, p.monthKey));
      expect(p.income.amount).toBe(sum(rows.filter((r) => r.type === 'income')));
      expect(p.expense.amount).toBe(sum(rows.filter((r) => r.type === 'expense')));
      expect(p.net.amount).toBe(p.income.amount - p.expense.amount);
    }

    // 2. Структура витрат за кореневими категоріями
    const oct = raw.filter((r) => inMonth(r, '2026-10') && r.type === 'expense');
    const rootOf = (id: string | null) => (id === cats.groceries ? cats.food : id);
    const expected = new Map<string | null, bigint>();
    for (const r of oct)
      expected.set(
        rootOf(r.category_id),
        (expected.get(rootOf(r.category_id)) ?? 0n) + BigInt(r.base_amount_minor),
      );
    const got = new Map(d.summary.expenseByCategory.map((c) => [c.categoryId, c.total.amount]));
    expect(got).toEqual(expected);
    expect(d.summary.expense.amount).toBe(sum(oct));

    // 3. По днях: накопичено проти попереднього місяця
    const daysOct = d.daily.filter((p) => p.cumulative !== null);
    expect(daysOct).toHaveLength(31);
    for (const p of d.daily) {
      const upTo = oct.filter((r) => r.local_date <= p.date);
      expect(p.cumulative?.amount).toBe(sum(upTo));
      expect(p.expense.amount).toBe(sum(oct.filter((r) => r.local_date === p.date)));
    }
    const sep = raw.filter((r) => inMonth(r, '2026-09') && r.type === 'expense');
    expect(d.daily[29]?.previousCumulative?.amount).toBe(sum(sep));
    expect(d.daily[30]?.previousCumulative).toBeNull(); // у вересні 30 днів

    // 4. Net worth по рахунках на кінець місяця
    const end = d.netWorth.at(-1);
    expect(end?.date).toBe('2026-10-31');
    const signed = (acc: string) =>
      raw
        .filter((r) => r.account_id === acc && r.local_date <= '2026-10-31')
        .reduce((a, r) => a + (r.type === 'income' ? 1n : -1n) * BigInt(r.amount_minor), 0n);
    const card = 2_000_000n + signed(cardId) - 200_000n;
    const cash = 150_000n + signed(cashId) + 200_000n;
    expect(end?.accounts.map((a) => [a.accountId, a.value?.amount])).toEqual([
      [cardId, card],
      [cashId, cash],
    ]);
    expect(end?.total.amount).toBe(card + cash);
    const nw = await svc.accounts.netWorth(hid, end?.date);
    expect(nw.total.amount).toBe(card + cash);

    // 5. Порівняння MoM і YoY
    expect(d.vsPrevious.expense.previous.amount).toBe(sum(sep));
    expect(d.vsPrevious.expense.current.amount).toBe(sum(oct));
    const yearAgo = raw.filter((r) => inMonth(r, '2025-10') && r.type === 'expense');
    expect(d.vsYearAgo.expense.previous.amount).toBe(sum(yearAgo));

    // Топ продавців: регістр і пробіли не розділяють
    expect(d.merchants[0]).toMatchObject({ merchant: 'Ювелір', count: 1 });
    const silpo = d.merchants.find((m) => m.merchant.toLowerCase().trim() === 'сільпо');
    expect(silpo?.total.amount).toBe(123_456n + 31_010n);
    expect(silpo?.count).toBe(2);
  });

  it('учасник бачить спільне + своє; власник — усе; чужий — нічого', async () => {
    const q = { householdId: hid, monthKey: '2026-10' };
    const o = await svc.analytics.dashboard(q);
    const m = await memberSvc.analytics.dashboard(q);
    const visible = raw.filter(
      (r) =>
        inMonth(r, '2026-10') &&
        r.type === 'expense' &&
        (r.is_shared || r.user_id === member.userId),
    );
    expect(m.summary.expense.amount).toBe(sum(visible));
    expect(o.summary.expense.amount - m.summary.expense.amount).toBe(500_000n);
    const mine = await svc.analytics.dashboard({ ...q, userId: member.userId });
    expect(mine.summary.expense.amount).toBe(64_000n + 82_000n);
    await expect(stranger.analytics.dashboard(q)).rejects.toThrow();
  });

  it('експорт: XLSX і CSV лише за обраний період, понад 1000 рядків (пагінація)', async () => {
    const rows = Array.from({ length: 1105 }, (_, i) => ({
      household_id: hid,
      account_id: cardId,
      user_id: owner.userId,
      type: 'expense' as const,
      amount_minor: 100 + i,
      base_amount_minor: 100 + i,
      currency: 'UAH',
      local_date: `2026-08-${String((i % 28) + 1).padStart(2, '0')}`,
      occurred_at: `2026-08-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
      merchant: `Магазин ${String(i % 7)}`,
    }));
    const { error } = await admin.from('transactions').insert(rows);
    expect(error).toBeNull();
    const xlsx = await svc.exports.file({ householdId: hid, monthKey: '2026-08' }, 'xlsx', 'uk');
    expect(xlsx.rows).toBe(1105);
    expect(xlsx.filename).toMatch(/2026-08\.xlsx$/);
    const files = unzipStore(xlsx.data);
    const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
    expect(sheet.match(/<row /g)).toHaveLength(1106);
    const csv = await svc.exports.file({ householdId: hid, monthKey: '2026-10' }, 'csv', 'en');
    expect(csv.rows).toBe(raw.filter((r) => inMonth(r, '2026-10')).length + 1); // + переказ
    const d = await svc.analytics.dashboard({ householdId: hid, monthKey: '2026-08' });
    expect(d.summary.transactionCount).toBe(1105);
    expect(d.summary.expense.amount).toBe(
      rows.reduce((a, r) => a + BigInt(r.base_amount_minor), 0n),
    );
  });

  describe.skipIf(!realtime)('Realtime', () => {
    const channels: { unsubscribe: () => Promise<unknown> }[] = [];
    afterAll(async () => {
      await Promise.all(channels.map((c) => c.unsubscribe()));
    });

    it('учасник отримує подію про спільну операцію, але не про особисту власника', async () => {
      const tables: string[] = [];
      let resolveReady: () => void = () => undefined;
      const ready = new Promise<void>((r) => (resolveReady = r));
      const unsubscribe = createSupabaseLiveUpdates(member.client).subscribe({
        householdId: hid,
        onChange: (table) => tables.push(table),
        onStatus: (s) => {
          if (s === 'live') resolveReady();
        },
      });
      channels.push({
        unsubscribe: () => {
          unsubscribe();
          return Promise.resolve();
        },
      });
      await ready;
      await new Promise((r) => setTimeout(r, 1500));
      // сирий канал — щоб перевірити, які саме рядки прийшли (RLS)
      const seen: { merchant: string | null; is_shared: boolean }[] = [];
      let resolveShared: () => void = () => undefined;
      const sharedSeen = new Promise<void>((r) => (resolveShared = r));
      let resolveRaw: () => void = () => undefined;
      const rawReady = new Promise<void>((r) => (resolveRaw = r));
      const ch = member.client
        .channel(`it8-${hid}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'transactions', filter: `household_id=eq.${hid}` },
          (payload) => {
            const row = payload.new as { merchant: string | null; is_shared: boolean };
            seen.push(row);
            if (row.merchant === 'RT спільна') resolveShared();
          },
        )
        .subscribe((status) => {
          if (status === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED) resolveRaw();
        });
      channels.push(ch);
      await rawReady;
      await new Promise((r) => setTimeout(r, 1500));
      await svc.transactions.create({
        householdId: hid,
        accountId: cardId,
        type: 'expense',
        amount: '10',
        localDate: '2026-10-25',
        merchant: 'RT особиста',
        isShared: false,
      });
      await svc.transactions.create({
        householdId: hid,
        accountId: cardId,
        type: 'expense',
        amount: '11',
        localDate: '2026-10-25',
        merchant: 'RT спільна',
      });
      await Promise.race([
        sharedSeen,
        new Promise((_, rej) => {
          setTimeout(() => {
            rej(new Error('no realtime event'));
          }, 15000);
        }),
      ]);
      await new Promise((r) => setTimeout(r, 500));
      // події попередніх тестів (масова вставка) можуть приходити із запізненням — їх пропускаємо
      const rt = seen.map((s) => s.merchant).filter((m) => m?.startsWith('RT '));
      expect(rt).toEqual(['RT спільна']);
      expect(tables).toContain('transactions');
      await svc.categories.create({ householdId: hid, name: 'Т8 Нова' });
      await vi.waitFor(
        () => {
          expect(tables).toContain('categories');
        },
        { timeout: 10000 },
      );
    }, 30000);
  });
});
