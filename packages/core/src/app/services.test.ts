import { describe, expect, it } from 'vitest';
import { money } from '../money/money.js';
import { buildCategoryTree } from './categories.js';
import { FxRateMissingError, NotFoundError, ValidationError } from './errors.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';
import { summarizePeriod } from './summary.js';

// 2026-11-24 10:00 у Києві (UTC+2)
const NOW = '2026-11-24T08:00:00Z';

async function setup(opts: { monthStartDay?: number; fxRates?: Record<string, string> } = {}) {
  const repo = createMemoryRepository(opts.fxRates ? { fxRates: opts.fxRates } : {});
  const svc = createFinanceServices(repo, () => NOW);
  const hid = await svc.households.create({
    name: 'Дім',
    displayName: 'Макс',
    monthStartDay: opts.monthStartDay ?? 1,
  });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
    openingBalance: '1 000',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
  });
  const food = await svc.categories.create({ householdId: hid, name: 'Їжа' });
  const groceries = await svc.categories.create({
    householdId: hid,
    name: 'Продукти',
    parentId: food.id,
  });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
  });
  return { repo, svc, hid, card, usd, food, groceries, salary };
}

const reason = (fn: () => Promise<unknown>) =>
  fn().then(
    () => 'ok',
    (e: unknown) => (e instanceof ValidationError ? `${e.field}:${e.reason}` : String(e)),
  );

describe('transactions.create', () => {
  it('парсить суму у валюті рахунку і бере дату/час з таймзони household', async () => {
    const { svc, hid, card, groceries } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '65,50',
      categoryId: groceries.id,
      merchant: '  Сільпо  ',
    });
    expect(tx.amount).toEqual(money(6550n, 'UAH'));
    expect(tx.baseAmount).toEqual(money(6550n, 'UAH'));
    expect(tx.localDate).toBe('2026-11-24');
    expect(tx.occurredAt).toBe(NOW);
    expect(tx.merchant).toBe('Сільпо');
    expect(tx.isShared).toBe(true);
  });

  it('дата без часу (не сьогодні) → 12:00 локального дня', async () => {
    const { svc, hid, card } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '10',
      localDate: '2026-11-20',
    });
    expect(tx.occurredAt).toBe('2026-11-20T10:00:00Z');
    expect(tx.localDate).toBe('2026-11-20');
  });

  it('точний момент біля опівночі — локальна дата за Києвом', async () => {
    const { svc, hid, card } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '10',
      occurredAt: '2026-11-23T22:30:00Z',
    });
    expect(tx.localDate).toBe('2026-11-24');
  });

  it('валідація: сума, валюта, категорія, тексти', async () => {
    const { svc, hid, card, usd, groceries, salary } = await setup();
    const base = { householdId: hid, accountId: card.id, type: 'expense' as const };
    expect(await reason(() => svc.transactions.create({ ...base, amount: '0' }))).toBe(
      'amount:not_positive',
    );
    expect(await reason(() => svc.transactions.create({ ...base, amount: '-5' }))).toBe(
      'amount:not_positive',
    );
    expect(await reason(() => svc.transactions.create({ ...base, amount: '1,250' }))).toBe(
      'amount:ambiguous_separator',
    );
    expect(await reason(() => svc.transactions.create({ ...base, amount: '5 USD' }))).toBe(
      'amount:currency_mismatch',
    );
    expect(await reason(() => svc.transactions.create({ ...base, amount: money(5n, 'USD') }))).toBe(
      'amount:currency_mismatch',
    );
    expect(
      await reason(() => svc.transactions.create({ ...base, amount: '5', categoryId: salary.id })),
    ).toBe('categoryId:kind_mismatch');
    expect(
      await reason(() => svc.transactions.create({ ...base, amount: '5', categoryId: 'nope' })),
    ).toBe('categoryId:not_found');
    expect(
      await reason(() =>
        svc.transactions.create({ ...base, amount: '5', merchant: 'x'.repeat(201) }),
      ),
    ).toBe('merchant:too_long');
    expect(
      await reason(() =>
        svc.transactions.create({ ...base, amount: '5', localDate: '2026-13-01' }),
      ),
    ).toBe('localDate:invalid');
    expect(
      await reason(() => svc.transactions.create({ ...base, accountId: 'nope', amount: '5' })),
    ).toBe('accountId:not_found');
    expect(
      await reason(() =>
        svc.transactions.create({ ...base, accountId: usd.id, amount: '5', fxRate: 'abc' }),
      ),
    ).toBe('fxRate:invalid');
    expect(
      await reason(() =>
        svc.transactions.create({ ...base, amount: '5', categoryId: groceries.id }),
      ),
    ).toBe('ok');
  });

  it('іноземна валюта: ручний курс або FxRateMissingError', async () => {
    const { svc, hid, usd } = await setup();
    await expect(
      svc.transactions.create({
        householdId: hid,
        accountId: usd.id,
        type: 'expense',
        amount: '10',
      }),
    ).rejects.toBeInstanceOf(FxRateMissingError);
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: usd.id,
      type: 'expense',
      amount: '10',
      fxRate: '41.5',
    });
    expect(tx.baseAmount).toEqual(money(41500n, 'UAH'));
    expect(tx.fxRate).toBe('41.5');
  });

  it('ідемпотентність: той самий ключ повертає той самий запис', async () => {
    const { svc, hid, card, repo } = await setup();
    const input = {
      householdId: hid,
      accountId: card.id,
      type: 'expense' as const,
      amount: '5',
      idempotencyKey: 'tg:1:2',
    };
    const a = await svc.transactions.create(input);
    const b = await svc.transactions.create(input);
    expect(b.id).toBe(a.id);
    expect(repo.transactions).toHaveLength(1);
  });

  it('неіснуючий household → NotFoundError', async () => {
    const { svc, card } = await setup();
    await expect(
      svc.transactions.create({
        householdId: 'x',
        accountId: card.id,
        type: 'expense',
        amount: '5',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('transactions.update / remove / undo', () => {
  it('редагування суми, дати і категорії; зміна типу скидає несумісну категорію', async () => {
    const { svc, hid, card, groceries } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '5',
      categoryId: groceries.id,
    });
    const upd = await svc.transactions.update(tx.id, {
      amount: '7.25',
      localDate: '2026-11-01',
      note: '  ',
    });
    expect(upd.amount.amount).toBe(725n);
    expect(upd.localDate).toBe('2026-11-01');
    expect(upd.note).toBeNull();
    const asIncome = await svc.transactions.update(tx.id, { type: 'income' });
    expect(asIncome.categoryId).toBeNull();
  });

  it('зміна рахунку на іншу валюту без нової суми — помилка', async () => {
    const { svc, hid, card, usd } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '5',
    });
    expect(await reason(() => svc.transactions.update(tx.id, { accountId: usd.id }))).toBe(
      'amount:currency_mismatch',
    );
  });

  it('delete → undo відновлює, undo створення видаляє', async () => {
    const { svc, hid, card } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '5',
    });
    await svc.transactions.remove(tx.id);
    expect((await svc.transactions.list({ householdId: hid })).items).toHaveLength(0);
    const restored = await svc.transactions.undo(tx.id);
    expect(restored.deletedAt).toBeNull();
    const undone = await svc.transactions.undo(tx.id);
    expect(undone.deletedAt).not.toBeNull();
    await expect(svc.transactions.update(tx.id, { amount: '1' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('undo редагування повертає попередній стан', async () => {
    const { svc, hid, card } = await setup();
    const tx = await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '5',
    });
    await svc.transactions.update(tx.id, { amount: '9' });
    expect((await svc.transactions.undoLast(hid)).amount.amount).toBe(500n);
  });
});

describe('transactions.list / summary', () => {
  it('бюджетний місяць із month_start_day=25 (позначка — місяць кінця)', async () => {
    const { svc, hid, card } = await setup({ monthStartDay: 25 });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '1',
      localDate: '2026-11-24',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '2',
      localDate: '2026-11-25',
    });
    const current = await svc.transactions.list({ householdId: hid });
    expect([current.from, current.to]).toEqual(['2026-10-25', '2026-11-25']);
    expect(current.items.map((t) => t.amount.amount)).toEqual([100n]);
    const dec = await svc.transactions.list({ householdId: hid, monthKey: '2026-12' });
    expect(dec.items.map((t) => t.amount.amount)).toEqual([200n]);
    expect(
      await reason(() => svc.transactions.list({ householdId: hid, monthKey: '2026-13' })),
    ).toBe('monthKey:invalid');
  });

  it('фільтри: батьківська категорія включає підкатегорії, рахунок, shared/personal', async () => {
    const { svc, hid, card, usd, food, groceries } = await setup({ fxRates: { 'USD/UAH': '40' } });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '1',
      categoryId: groceries.id,
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '2',
      categoryId: food.id,
      isShared: false,
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: usd.id,
      type: 'expense',
      amount: '3',
    });
    expect(
      (await svc.transactions.list({ householdId: hid, categoryId: food.id })).items,
    ).toHaveLength(2);
    expect(
      (await svc.transactions.list({ householdId: hid, categoryId: groceries.id })).items,
    ).toHaveLength(1);
    expect(
      (await svc.transactions.list({ householdId: hid, accountId: usd.id })).items,
    ).toHaveLength(1);
    expect((await svc.transactions.list({ householdId: hid, isShared: false })).items).toHaveLength(
      1,
    );
  });

  it('зведення: income/expense/net у базовій валюті і розріз по кореневих категоріях', async () => {
    const { svc, hid, card, usd, food, groceries, salary } = await setup({
      fxRates: { 'USD/UAH': '40' },
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '100',
      categoryId: groceries.id,
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '50',
      categoryId: food.id,
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: usd.id,
      type: 'expense',
      amount: '1',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'income',
      amount: '1000',
      categoryId: salary.id,
    });
    const s = await svc.transactions.summary({ householdId: hid });
    expect(s.income).toEqual(money(100000n, 'UAH'));
    expect(s.expense).toEqual(money(19000n, 'UAH'));
    expect(s.net).toEqual(money(81000n, 'UAH'));
    expect(s.transactionCount).toBe(4);
    const [first, second] = s.expenseByCategory;
    expect(first?.name).toBe('Їжа');
    expect(first?.total.amount).toBe(15000n);
    expect(first?.count).toBe(2);
    expect(first?.children.map((c) => [c.name, c.total.amount])).toEqual([['Продукти', 10000n]]);
    expect(second?.categoryId).toBeNull();
    expect(second?.total.amount).toBe(4000n);
  });
});

describe('summarizePeriod (чиста функція)', () => {
  it('порожній період', () => {
    const s = summarizePeriod([], [], 'UAH');
    expect(s.net).toEqual(money(0n, 'UAH'));
    expect(s.expenseByCategory).toEqual([]);
  });
  it('net може бути відʼємним, частки сумуються в 1', () => {
    const s = summarizePeriod(
      [
        { type: 'expense', categoryId: null, totalMinor: 300n, count: 1 },
        { type: 'expense', categoryId: 'c', totalMinor: 100n, count: 1 },
        { type: 'income', categoryId: null, totalMinor: 100n, count: 1 },
      ],
      [],
      'UAH',
    );
    expect(s.net.amount).toBe(-300n);
    expect(s.expenseByCategory.reduce((a, c) => a + c.share, 0)).toBeCloseTo(1);
  });
});

describe('accounts', () => {
  it('баланси рахує репозиторій; дубль назви і невідома валюта відхиляються', async () => {
    const { svc, hid, card } = await setup();
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '100',
    });
    const list = await svc.accounts.listWithBalances(hid);
    expect(list.map((a) => [a.name, a.balance.amount])).toEqual([
      ['Картка', 90000n],
      ['Долари', 0n],
    ]);
    expect(
      await reason(() =>
        svc.accounts.create({ householdId: hid, name: 'картка', type: 'card', currency: 'UAH' }),
      ),
    ).toBe('name:duplicate');
    expect(
      await reason(() =>
        svc.accounts.create({ householdId: hid, name: 'Фунти', type: 'cash', currency: 'GBP' }),
      ),
    ).toBe('currency:invalid');
    expect(
      await reason(() =>
        svc.accounts.create({ householdId: hid, name: 'X', type: 'crypto', currency: 'UAH' }),
      ),
    ).toBe('type:invalid');
    const debt = await svc.accounts.create({
      householdId: hid,
      name: 'Кредитка',
      type: 'card',
      currency: 'UAH',
      openingBalance: '-2500',
    });
    expect(debt.openingBalance.amount).toBe(-250000n);
    await svc.accounts.archive(debt);
    expect((await svc.accounts.listWithBalances(hid)).map((a) => a.name)).not.toContain('Кредитка');
  });
});

describe('categories', () => {
  it('два рівні, kind успадковується від батька, унікальність серед сусідів', async () => {
    const { svc, hid, food, groceries, salary } = await setup();
    expect(
      await reason(() =>
        svc.categories.create({ householdId: hid, name: 'Овочі', parentId: groceries.id }),
      ),
    ).toBe('parentId:too_deep');
    expect(
      await reason(() =>
        svc.categories.create({ householdId: hid, name: 'X', parentId: food.id, kind: 'income' }),
      ),
    ).toBe('kind:parent_kind_mismatch');
    expect(
      await reason(() =>
        svc.categories.create({ householdId: hid, name: ' продукти ', parentId: food.id }),
      ),
    ).toBe('name:duplicate');
    expect(await reason(() => svc.categories.create({ householdId: hid, name: '   ' }))).toBe(
      'name:required',
    );
    const bonus = await svc.categories.create({
      householdId: hid,
      name: 'Премія',
      parentId: salary.id,
    });
    expect(bonus.kind).toBe('income');
    const tree = await svc.categories.tree(hid, 'expense');
    expect(tree.map((n) => [n.name, n.children.map((c) => c.name)])).toEqual([
      ['Їжа', ['Продукти']],
    ]);
  });

  it('buildCategoryTree приховує архівні', () => {
    const base = {
      householdId: 'h',
      kind: 'expense' as const,
      icon: null,
      isSystem: false,
      sortOrder: 0,
    };
    const tree = buildCategoryTree([
      { ...base, id: 'a', parentId: null, name: 'Б', archived: false },
      { ...base, id: 'b', parentId: null, name: 'А', archived: false },
      { ...base, id: 'c', parentId: 'a', name: 'В', archived: true },
    ]);
    expect(tree.map((n) => [n.name, n.children.length])).toEqual([
      ['А', 0],
      ['Б', 0],
    ]);
  });
});

describe('households', () => {
  it('створення з валідацією, перемикання, soft delete і відновлення', async () => {
    const { svc, hid, repo } = await setup();
    expect(
      await reason(() =>
        svc.households.create({ name: 'X', displayName: 'Y', timeZone: 'Mars/Base' }),
      ),
    ).toBe('timeZone:invalid');
    expect(
      await reason(() => svc.households.create({ name: 'X', displayName: 'Y', monthStartDay: 31 })),
    ).toBe('monthStartDay:invalid');
    expect(await reason(() => svc.households.acceptInvite('bad', 'Y'))).toBe('token:invalid');
    const second = await svc.households.create({ name: 'Дача', displayName: 'Макс' });
    expect((await svc.households.current())?.id).toBe(second);
    await svc.households.switchTo(hid);
    expect((await svc.households.current())?.id).toBe(hid);
    const challenge = await svc.destructive.request({
      action: 'delete_household',
      householdId: hid,
      targets: [hid],
    });
    const code = repo.confirmMailbox.at(-1)?.code;
    if (!code) throw new Error('expected confirmation email');
    await svc.households.remove(hid, { id: challenge.id, code });
    expect((await svc.households.current())?.id).toBe(second);
    await svc.households.restore(hid);
    expect((await svc.households.list()).find((h) => h.id === hid)?.deletedAt).toBeNull();
    await svc.households.updateSettings(hid, { monthStartDay: 10, name: 'Квартира' });
    expect((await svc.households.list()).find((h) => h.id === hid)?.settings.monthStartDay).toBe(
      10,
    );
  });
  it('моє імʼя в household: валідація і зміна лише свого профілю', async () => {
    const { svc, hid } = await setup();
    expect(await reason(() => svc.households.setMyDisplayName(hid, '   '))).toBe(
      'displayName:required',
    );
    expect(await reason(() => svc.households.setMyDisplayName(hid, 'x'.repeat(65)))).toBe(
      'displayName:too_long',
    );
    await svc.households.setMyDisplayName(hid, '  Демо   користувач ');
    expect((await svc.households.members(hid)).map((m) => m.displayName)).toEqual([
      'Демо користувач',
    ]);
    expect((await svc.households.settings(hid)).displayName).toBe('Демо користувач');
  });
});
