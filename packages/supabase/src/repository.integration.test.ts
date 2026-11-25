/**
 * Інтеграційний тест адаптера проти локального Supabase (`pnpm supabase:start`).
 * Пропускається, якщо не задані SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY
 * (у CI їх експортує job `db` після `supabase start`).
 */
import { randomUUID } from 'node:crypto';
import {
  ForbiddenError,
  FxRateMissingError,
  NotFoundError,
  type FinanceServices,
  createFinanceServices,
  money,
} from '@crab/core';
import { createClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from './repository.js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = Boolean(url && anonKey && serviceKey);

async function signedInClient(): Promise<CrabSupabaseClient> {
  if (!url || !anonKey || !serviceKey) throw new Error('env');
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const email = `it-${randomUUID()}@example.test`;
  const password = `pw-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  const client: CrabSupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error) throw signed.error;
  return client;
}

describe.skipIf(!enabled)('Supabase FinanceRepository (інтеграція)', () => {
  let owner: FinanceServices;
  let stranger: FinanceServices;
  let member: FinanceServices;
  let hid: string;
  let ownerClient: CrabSupabaseClient;

  beforeAll(async () => {
    ownerClient = await signedInClient();
    owner = createFinanceServices(createSupabaseFinanceRepository(ownerClient));
    stranger = createFinanceServices(createSupabaseFinanceRepository(await signedInClient()));
    member = createFinanceServices(createSupabaseFinanceRepository(await signedInClient()));
    hid = await owner.households.create({ name: 'Інтеграція', displayName: 'Власник' });
  });

  it('household поточний, дефолтні категорії засіяні', async () => {
    expect((await owner.households.current())?.id).toBe(hid);
    const tree = await owner.categories.tree(hid, 'expense');
    expect(tree.length).toBeGreaterThan(5);
    expect(tree.some((n) => n.children.length > 0)).toBe(true);
  });

  it('повний цикл транзакції: create → list → summary → update → delete → undo', async () => {
    const card = await owner.accounts.create({
      householdId: hid,
      name: 'Картка',
      type: 'card',
      currency: 'UAH',
      openingBalance: '1000',
    });
    const food = (await owner.categories.tree(hid, 'expense'))[0];
    if (!food) throw new Error('no categories');
    const tx = await owner.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '65,50',
      categoryId: food.id,
      merchant: 'Сільпо',
    });
    expect(tx.amount).toEqual(money(6550n, 'UAH'));
    expect(tx.baseAmount).toEqual(money(6550n, 'UAH'));

    const listed = await owner.transactions.list({ householdId: hid });
    expect(listed.items.map((t) => t.id)).toContain(tx.id);
    const summary = await owner.transactions.summary({ householdId: hid });
    expect(summary.expense.amount).toBe(6550n);
    expect(summary.expenseByCategory[0]?.categoryId).toBe(food.id);

    const upd = await owner.transactions.update(tx.id, { amount: '70' });
    expect(upd.amount.amount).toBe(7000n);
    const balances = await owner.accounts.listWithBalances(hid);
    expect(balances.find((a) => a.id === card.id)?.balance.amount).toBe(100000n - 7000n);

    await owner.transactions.remove(tx.id);
    expect((await owner.transactions.list({ householdId: hid })).items).toHaveLength(0);
    const restored = await owner.transactions.undo(tx.id);
    expect(restored.deletedAt).toBeNull();
    expect(restored.amount.amount).toBe(7000n);
  });

  it('валюта: без курсу — FxRateMissingError, з ручним — base у гривні', async () => {
    const usd = await owner.accounts.create({
      householdId: hid,
      name: 'USD',
      type: 'cash',
      currency: 'USD',
    });
    await expect(
      owner.transactions.create({
        householdId: hid,
        accountId: usd.id,
        type: 'expense',
        amount: '10',
        localDate: '2001-01-01',
      }),
    ).rejects.toBeInstanceOf(FxRateMissingError);
    const tx = await owner.transactions.create({
      householdId: hid,
      accountId: usd.id,
      type: 'expense',
      amount: '10.01',
      fxRate: '41.2345',
    });
    expect(tx.baseAmount).toEqual(money(41276n, 'UAH')); // 1001 × 41.2345 = 41275.73 → 41276
    expect(tx.fxRate).toBe('41.2345');
  });

  it('чужий користувач не бачить і не змінює household', async () => {
    expect(await stranger.households.list()).toEqual([]);
    expect(await stranger.accounts.list(hid)).toEqual([]);
    const any = (await owner.transactions.list({ householdId: hid })).items[0];
    if (!any) throw new Error('no tx');
    await expect(stranger.transactions.update(any.id, { amount: '1' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(stranger.households.invite(hid)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('інвайт: member приєднується, бачить спільне, не бачить особисте власника', async () => {
    const card = (await owner.accounts.list(hid))[0];
    if (!card) throw new Error('no account');
    await owner.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '1',
      isShared: false,
      note: 'особисте',
    });
    const { token } = await owner.households.invite(hid);
    expect(await member.households.acceptInvite(token, 'Учасник')).toBe(hid);
    const seen = await member.transactions.list({ householdId: hid });
    expect(seen.items.length).toBeGreaterThan(0);
    expect(seen.items.some((t) => t.note === 'особисте')).toBe(false);
    expect((await owner.households.members(hid)).map((m) => m.role).sort()).toEqual([
      'member',
      'owner',
    ]);
    await expect(member.households.updateSettings(hid, { name: 'Злам' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('моє імʼя: кожен змінює лише свій профіль (owner не перейменовує інших)', async () => {
    const names = async () =>
      (await owner.households.members(hid)).map((m) => [m.role, m.displayName]).sort();
    await owner.households.setMyDisplayName(hid, 'Власник');
    await member.households.setMyDisplayName(hid, 'Учасниця');
    expect(await names()).toEqual([
      ['member', 'Учасниця'],
      ['owner', 'Власник'],
    ]);
    await expect(stranger.households.setMyDisplayName(hid, 'Чужий')).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect(await names()).toEqual([
      ['member', 'Учасниця'],
      ['owner', 'Власник'],
    ]);
  });

  it('перекази: у межах валюти й між валютами, баланси, undo', async () => {
    const card = await owner.accounts.create({
      householdId: hid,
      name: 'Подушка',
      type: 'savings',
      currency: 'UAH',
    });
    const main = (await owner.accounts.list(hid)).find((a) => a.name === 'Картка');
    const usd = (await owner.accounts.list(hid)).find((a) => a.currency === 'USD');
    if (!main || !usd) throw new Error('no accounts');
    const before = await owner.transactions.summary({ householdId: hid });

    const tr = await owner.transfers.create({
      householdId: hid,
      fromAccountId: main.id,
      toAccountId: card.id,
      amount: '100',
      note: 'відкладаю',
    });
    expect(tr.toAmount).toEqual(money(10000n, 'UAH'));
    const fx = await owner.transfers.create({
      householdId: hid,
      fromAccountId: main.id,
      toAccountId: usd.id,
      amount: '415',
      receivedAmount: '10',
    });
    expect(fx.toAmount).toEqual(money(1000n, 'USD'));
    expect(fx.fxRateSource).toBe('manual');
    expect(Number(fx.fxRate)).toBeCloseTo(0.0240963855, 8);

    const balances = await owner.accounts.listWithBalances(hid);
    expect(balances.find((a) => a.id === card.id)?.balance.amount).toBe(10000n);
    const after = await owner.transactions.summary({ householdId: hid });
    expect(after.expense).toEqual(before.expense);

    const listed = await owner.transfers.list({ householdId: hid, accountId: usd.id });
    expect(listed.items.map((t) => t.id)).toEqual([fx.id]);
    const upd = await owner.transfers.update(tr.id, { amount: '150' });
    expect(upd.toAmount.amount).toBe(15000n);
    await owner.transfers.remove(tr.id);
    expect((await owner.transfers.list({ householdId: hid })).items).toHaveLength(1);
    expect((await owner.transfers.undo(tr.id)).deletedAt).toBeNull();
    await expect(
      owner.transfers.create({
        householdId: hid,
        fromAccountId: main.id,
        toAccountId: main.id,
        amount: '1',
      }),
    ).rejects.toThrow();
  });

  it('оцінка рахунків у гривні: ручний курс household як запасний', async () => {
    const ins = await ownerClient.from('fx_rates').insert({
      household_id: hid,
      base_currency: 'USD',
      quote_currency: 'UAH',
      rate: 41.5,
      rate_date: '2000-01-01',
      source: 'manual',
    });
    expect(ins.error).toBeNull();
    const worth = await owner.accounts.netWorth(hid);
    const usd = worth.accounts.find((a) => a.currency === 'USD');
    expect(usd?.valuationRate).not.toBeNull();
    expect(worth.unvalued).toEqual([]);
    const sum = worth.accounts.reduce((acc, a) => acc + (a.baseBalance?.amount ?? 0n), 0n);
    expect(worth.total).toEqual(money(sum, 'UAH'));
  });

  it('бюджети: керують усі учасники, ліміт по місяцях з історією', async () => {
    const food = (await owner.categories.tree(hid, 'expense'))[0];
    if (!food) throw new Error('no categories');
    const total = await owner.budgets.set({ householdId: hid, categoryId: null, amount: '100' });
    await owner.budgets.set({ householdId: hid, categoryId: food.id, amount: '1000' });
    const o = await owner.budgets.overview({ householdId: hid });
    expect(o.total?.status).toBe('exceeded');
    const line = o.categories.find((l) => l.budget.categoryId === food.id);
    expect(line?.spent.amount).toBe(7000n);
    expect(line?.status).toBe('ok');
    expect(line?.inherited).toBe(false);
    const month = o.month?.key ?? '';
    // member теж керує бюджетами (рішення 24.11.2026)
    const changed = await member.budgets.set({
      householdId: hid,
      categoryId: food.id,
      amount: '1200',
      warnPct: 90,
    });
    expect(changed.warnPct).toBe(90);
    // ліміт на наступний рік; поточний місяць лишається з власним лімітом
    const next = `${String(Number(month.slice(0, 4)) + 1)}-01`;
    await member.budgets.set({
      householdId: hid,
      categoryId: food.id,
      amount: '1500',
      monthKey: next,
    });
    const history = await owner.budgets.history(hid, changed.id);
    expect(history.map((l) => l.limit.amount)).toEqual([150000n, 120000n]);
    const later = `${String(Number(month.slice(0, 4)) + 2)}-03`;
    const inherited = (await owner.budgets.overview({ householdId: hid, monthKey: later }))
      .categories[0];
    expect([inherited?.limit.amount, inherited?.inherited]).toEqual([150000n, true]);
    await expect(
      stranger.budgets.set({ householdId: hid, categoryId: null, amount: '1' }),
    ).rejects.toThrow();
    await member.budgets.remove(hid, total.id);
    expect((await owner.budgets.list(hid)).map((b) => b.categoryId)).toEqual([food.id]);
  });

  it('налаштування бота: рахунок за замовчуванням, Telegram-посилання, /undo для переказу', async () => {
    const accounts = await owner.accounts.list(hid);
    const main = accounts.find((a) => a.name === 'Картка');
    const savings = accounts.find((a) => a.name === 'Подушка');
    if (!main || !savings) throw new Error('no accounts');
    await owner.households.setDefaultAccount(hid, main.id);
    expect((await owner.households.settings(hid)).defaultAccountId).toBe(main.id);
    await expect(owner.households.setDefaultAccount(hid, randomUUID())).rejects.toThrow();
    await owner.households.setDefaultAccount(hid, null);
    expect((await owner.households.settings(hid)).defaultAccountId).toBeNull();

    const link = await owner.telegram.createLink(hid, 'crab_test_bot');
    expect(link.token).toMatch(/^[0-9a-f]{48}$/);
    expect(link.url).toContain('https://t.me/crab_test_bot?start=');
    expect(await owner.telegram.current()).toBeNull();

    const tr = await owner.transfers.create({
      householdId: hid,
      fromAccountId: main.id,
      toAccountId: savings.id,
      amount: '5',
    });
    const undone = await owner.transactions.undoLastEntry(hid);
    expect(undone.kind).toBe('transfer');
    expect(undone.kind === 'transfer' && undone.transfer.id).toBe(tr.id);
    expect(undone.kind === 'transfer' && undone.transfer.deletedAt).not.toBeNull();
  });
});
