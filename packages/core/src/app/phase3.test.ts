import { describe, expect, it } from 'vitest';
import { money } from '../money/money.js';
import { FxRateMissingError, NotFoundError, ValidationError } from './errors.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';
import { comparePeriods, summarizePeriod } from './summary.js';

const NOW = '2026-11-24T08:00:00Z';

async function setup(fxRates: Record<string, string> = { 'USD/UAH': '41.5', 'EUR/UAH': '45' }) {
  const repo = createMemoryRepository({ fxRates });
  const svc = createFinanceServices(repo, () => NOW);
  const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
    openingBalance: '10 000',
  });
  const savings = await svc.accounts.create({
    householdId: hid,
    name: 'Подушка',
    type: 'savings',
    currency: 'UAH',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
    openingBalance: '100',
  });
  const food = await svc.categories.create({ householdId: hid, name: 'Їжа' });
  const groceries = await svc.categories.create({
    householdId: hid,
    name: 'Продукти',
    parentId: food.id,
  });
  const taxi = await svc.categories.create({ householdId: hid, name: 'Таксі' });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
  });
  return { repo, svc, hid, card, savings, usd, food, groceries, taxi, salary };
}

const reason = (fn: () => Promise<unknown>) =>
  fn().then(
    () => 'ok',
    (e: unknown) => (e instanceof ValidationError ? `${e.field}:${e.reason}` : String(e)),
  );

describe('transfers', () => {
  it('переказ у межах валюти змінює обидва баланси і не впливає на зведення', async () => {
    const { svc, hid, card, savings } = await setup();
    const before = await svc.transactions.summary({ householdId: hid });
    const tr = await svc.transfers.create({
      householdId: hid,
      fromAccountId: card.id,
      toAccountId: savings.id,
      amount: '2 500',
      note: '  подушка ',
    });
    expect(tr.fromAmount).toEqual(money(250000n, 'UAH'));
    expect(tr.toAmount).toEqual(money(250000n, 'UAH'));
    expect(tr.note).toBe('подушка');
    expect(tr.localDate).toBe('2026-11-24');
    const balances = await svc.accounts.listWithBalances(hid);
    expect(balances.find((a) => a.id === card.id)?.balance.amount).toBe(750000n);
    expect(balances.find((a) => a.id === savings.id)?.balance.amount).toBe(250000n);
    const after = await svc.transactions.summary({ householdId: hid });
    expect(after.expense).toEqual(before.expense);
    expect(after.income).toEqual(before.income);
  });

  it('між валютами: сума зарахування або курс; обидва одразу — помилка', async () => {
    const { svc, hid, card, usd } = await setup();
    const buy = await svc.transfers.create({
      householdId: hid,
      fromAccountId: card.id,
      toAccountId: usd.id,
      amount: '4150',
      receivedAmount: '100 $',
    });
    expect(buy.toAmount).toEqual(money(10000n, 'USD'));
    const sell = await svc.transfers.create({
      householdId: hid,
      fromAccountId: usd.id,
      toAccountId: card.id,
      amount: '10',
      fxRate: '41,2',
    });
    expect(sell.toAmount).toEqual(money(41200n, 'UAH'));
    expect(sell.fxRate).toBe('41.2');
    expect(
      await reason(() =>
        svc.transfers.create({
          householdId: hid,
          fromAccountId: card.id,
          toAccountId: usd.id,
          amount: '1',
          receivedAmount: '1',
          fxRate: '0.02',
        }),
      ),
    ).toBe('fxRate:rate_conflict');
    expect(
      await reason(() =>
        svc.transfers.create({
          householdId: hid,
          fromAccountId: card.id,
          toAccountId: usd.id,
          amount: '1',
          receivedAmount: '1 грн',
        }),
      ),
    ).toBe('receivedAmount:currency_mismatch');
  });

  it('без курсу між валютами — FxRateMissingError від сховища', async () => {
    const { svc, hid, card, usd } = await setup({});
    await expect(
      svc.transfers.create({
        householdId: hid,
        fromAccountId: card.id,
        toAccountId: usd.id,
        amount: '100',
      }),
    ).rejects.toBeInstanceOf(FxRateMissingError);
  });

  it('валідація: той самий рахунок, невідомий рахунок, сума', async () => {
    const { svc, hid, card, savings } = await setup();
    const base = { householdId: hid, fromAccountId: card.id, toAccountId: savings.id };
    expect(
      await reason(() => svc.transfers.create({ ...base, toAccountId: card.id, amount: '1' })),
    ).toBe('toAccountId:same_account');
    expect(
      await reason(() => svc.transfers.create({ ...base, fromAccountId: 'nope', amount: '1' })),
    ).toBe('fromAccountId:not_found');
    expect(await reason(() => svc.transfers.create({ ...base, amount: '0' }))).toBe(
      'amount:not_positive',
    );
    expect(await reason(() => svc.transfers.create({ ...base, amount: '1,250' }))).toBe(
      'amount:ambiguous_separator',
    );
    expect(await reason(() => svc.transfers.create({ ...base, amount: '5 $' }))).toBe(
      'amount:currency_mismatch',
    );
  });

  it('редагування, видалення й undo; список за місяцем і рахунком', async () => {
    const { svc, hid, card, savings, usd } = await setup();
    const tr = await svc.transfers.create({
      householdId: hid,
      fromAccountId: card.id,
      toAccountId: savings.id,
      amount: '100',
      localDate: '2026-11-10',
    });
    await svc.transfers.create({
      householdId: hid,
      fromAccountId: usd.id,
      toAccountId: card.id,
      amount: '1',
      localDate: '2026-10-10',
    });
    const upd = await svc.transfers.update(tr.id, { amount: '150' });
    expect(upd.toAmount.amount).toBe(15000n);
    expect(await reason(() => svc.transfers.update(tr.id, { fromAccountId: usd.id }))).toBe(
      'amount:currency_mismatch',
    );
    expect((await svc.transfers.list({ householdId: hid })).items).toHaveLength(1);
    expect(
      (await svc.transfers.list({ householdId: hid, monthKey: '2026-10' })).items,
    ).toHaveLength(1);
    expect((await svc.transfers.list({ householdId: hid, accountId: usd.id })).items).toHaveLength(
      0,
    );
    await svc.transfers.remove(tr.id);
    expect((await svc.transfers.list({ householdId: hid })).items).toHaveLength(0);
    expect((await svc.transfers.undo(tr.id)).deletedAt).toBeNull();
    await expect(svc.transfers.update('nope', { amount: '1' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('accounts: оцінка в базовій валюті', () => {
  it('загальний баланс у гривні: валютні рахунки за курсом НБУ', async () => {
    const { svc, hid } = await setup();
    const worth = await svc.accounts.netWorth(hid);
    // 10 000 грн + 0 + 100 $ × 41,5
    expect(worth.total).toEqual(money(1415000n, 'UAH'));
    const usd = worth.accounts.find((a) => a.currency === 'USD');
    expect(usd?.balance).toEqual(money(10000n, 'USD'));
    expect(usd?.baseBalance).toEqual(money(415000n, 'UAH'));
    expect(usd?.valuationRate?.rate).toBe('41.5');
    expect(worth.unvalued).toEqual([]);
  });

  it('рахунок без курсу не входить у total і позначається', async () => {
    const { svc, hid, usd } = await setup({});
    const worth = await svc.accounts.netWorth(hid);
    expect(worth.total).toEqual(money(1000000n, 'UAH'));
    expect(worth.unvalued).toEqual([usd.id]);
  });
});

describe('budgets', () => {
  it('огляд місяця: загальний і категорійні, статуси за порогом', async () => {
    const { svc, hid, card, food, groceries, taxi } = await setup();
    await svc.budgets.set({ householdId: hid, categoryId: null, amount: '5000' });
    await svc.budgets.set({ householdId: hid, categoryId: food.id, amount: '1000' });
    await svc.budgets.set({ householdId: hid, categoryId: taxi.id, amount: '500', warnPct: 50 });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '1200',
      categoryId: groceries.id,
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '300',
      categoryId: taxi.id,
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '100',
      localDate: '2026-10-15',
      categoryId: taxi.id,
    });
    const o = await svc.budgets.overview({ householdId: hid });
    expect(o.total?.spent).toEqual(money(150000n, 'UAH'));
    expect(o.total?.status).toBe('ok');
    expect(
      o.categories.map((l) => [l.category?.name, l.status, l.spent.amount, l.remaining.amount]),
    ).toEqual([
      ['Їжа', 'exceeded', 120000n, -20000n],
      ['Таксі', 'warning', 30000n, 20000n],
    ]);
    const oct = await svc.budgets.overview({ householdId: hid, monthKey: '2026-10' });
    expect(oct.categories.find((l) => l.category?.name === 'Таксі')?.usedPct).toBe(20);
  });

  it('set оновлює існуючий бюджет; валідація; remove архівує', async () => {
    const { svc, hid, food, salary } = await setup();
    const a = await svc.budgets.set({ householdId: hid, categoryId: food.id, amount: '1000' });
    const b = await svc.budgets.set({
      householdId: hid,
      categoryId: food.id,
      amount: '1500',
      warnPct: 90,
    });
    expect(b.id).toBe(a.id);
    expect(b.limit).toEqual(money(150000n, 'UAH'));
    expect(b.warnPct).toBe(90);
    expect(
      await reason(() => svc.budgets.set({ householdId: hid, categoryId: salary.id, amount: '1' })),
    ).toBe('categoryId:kind_mismatch');
    expect(
      await reason(() => svc.budgets.set({ householdId: hid, categoryId: 'nope', amount: '1' })),
    ).toBe('categoryId:not_found');
    expect(
      await reason(() => svc.budgets.set({ householdId: hid, categoryId: null, amount: '0' })),
    ).toBe('amount:not_positive');
    expect(
      await reason(() => svc.budgets.set({ householdId: hid, categoryId: null, amount: '1 $' })),
    ).toBe('amount:currency_mismatch');
    expect(
      await reason(() =>
        svc.budgets.set({ householdId: hid, categoryId: null, amount: '1', warnPct: 0 }),
      ),
    ).toBe('warnPct:invalid');
    await svc.budgets.remove(hid, a.id);
    expect(await svc.budgets.list(hid)).toEqual([]);
    await expect(svc.budgets.remove(hid, a.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('порівняння з попереднім місяцем', () => {
  it('дельти доходів, витрат, різниці і категорій (у т.ч. зниклих)', async () => {
    const { svc, hid, card, groceries, taxi, salary } = await setup();
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '1000',
      categoryId: groceries.id,
      localDate: '2026-10-05',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '200',
      categoryId: taxi.id,
      localDate: '2026-10-06',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'income',
      amount: '5000',
      categoryId: salary.id,
      localDate: '2026-10-07',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '1500',
      categoryId: groceries.id,
      localDate: '2026-11-05',
    });
    const c = await svc.transactions.compare({ householdId: hid, monthKey: '2026-11' });
    expect(c.previousMonth.key).toBe('2026-10');
    expect(c.expense.delta).toEqual(money(30000n, 'UAH'));
    expect(c.expense.deltaPct).toBe(25);
    expect(c.income.deltaPct).toBe(-100);
    expect(c.net.current).toEqual(money(-150000n, 'UAH'));
    expect(c.expenseByCategory.map((r) => [r.name, r.delta.amount, r.deltaPct])).toEqual([
      ['Їжа', 50000n, 50],
      ['Таксі', -20000n, -100],
    ]);
  });

  it('comparePeriods: попереднє 0 → deltaPct null', () => {
    const empty = summarizePeriod([], [], 'UAH');
    const cur = summarizePeriod(
      [{ type: 'expense', categoryId: null, totalMinor: 100n, count: 1 }],
      [],
      'UAH',
    );
    const c = comparePeriods(cur, empty);
    expect(c.expense.deltaPct).toBeNull();
    expect(c.expenseByCategory[0]?.delta.amount).toBe(100n);
  });
});
