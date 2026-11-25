import { describe, expect, it } from 'vitest';
import { money } from '../money/money.js';
import { type LocalDate, parseLocalDate } from '../time/local-date.js';
import { ConflictError, ValidationError } from './errors.js';
import { digestInsight, weekStartOf } from './digest.js';
import { forecastGoals, monthsUntil } from './goal-forecast.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';
import type { GoalRow, Transaction } from './model.js';
import { detectPriceChanges, merchantKey } from './price-changes.js';
import { recurringDate, recurringDatesBetween } from './schedule.js';

let now = '2026-11-24T08:00:00Z';
const d = (s: string) => parseLocalDate(s);

async function setup(fxRates: Record<string, string> = { 'USD/UAH': '41.5' }) {
  now = '2026-11-24T08:00:00Z';
  const clock = () => now;
  const repo = createMemoryRepository({ fxRates, clock });
  const svc = createFinanceServices(repo, clock);
  const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
    openingBalance: '10 000',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
  });
  const subs = await svc.categories.create({ householdId: hid, name: 'Підписки' });
  const video = await svc.categories.create({
    householdId: hid,
    name: 'Відео',
    parentId: subs.id,
  });
  const food = await svc.categories.create({ householdId: hid, name: 'Продукти' });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
  });
  return { repo, svc, hid, card, usd, subs, video, food, salary };
}

const reason = (fn: () => Promise<unknown>) =>
  fn().then(
    () => 'ok',
    (e: unknown) => (e instanceof ValidationError ? `${e.field}:${e.reason}` : String(e)),
  );

function goal(p: Partial<GoalRow> & { id: string; targetMinor: bigint }): GoalRow {
  return {
    householdId: 'h',
    userId: 'u',
    name: p.id,
    deadline: null,
    accountId: null,
    priority: 3,
    isShared: true,
    archivedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    savedMinor: 0n,
    contributions: 0,
    lastContributionOn: null,
    ...p,
  };
}

describe('розклад платежів', () => {
  it('місяці рахуються від anchor з обрізанням до кінця місяця', () => {
    expect(recurringDate(d('2026-01-31'), 'monthly', 1, 1)).toBe('2026-02-28');
    expect(recurringDate(d('2026-01-31'), 'monthly', 1, 2)).toBe('2026-03-31');
    expect(recurringDate(d('2024-02-29'), 'yearly', 1, 1)).toBe('2025-02-28');
    expect(recurringDate(d('2026-01-05'), 'weekly', 2, 3)).toBe('2026-02-16');
    expect(recurringDate(d('2026-01-15'), 'monthly', 3, 1)).toBe('2026-04-15');
  });

  it('дати в періоді', () => {
    const s = { anchorDate: d('2026-11-03'), frequency: 'weekly' as const, intervalCount: 1 };
    expect(recurringDatesBetween(s, 0, d('2026-11-10'), d('2026-11-25'))).toEqual([
      '2026-11-10',
      '2026-11-17',
      '2026-11-24',
    ]);
  });
});

describe('прогноз цілей', () => {
  const today = d('2026-11-24');

  it('місяців до дедлайну: неповний — як цілий, мінімум 1', () => {
    expect(monthsUntil(today, d('2027-05-24'))).toBe(6);
    expect(monthsUntil(today, d('2027-05-25'))).toBe(7);
    expect(monthsUntil(today, d('2026-11-30'))).toBe(1);
  });

  it('скільки відкладати щомісяця і коли зберемо за поточного темпу', () => {
    const f = forecastGoals(
      [
        goal({
          id: 'a',
          targetMinor: 6_000_000n,
          savedMinor: 1_200_000n,
          deadline: d('2027-05-24'),
        }),
      ],
      1_000_000n,
      today,
    ).get('a');
    expect(f?.remainingMinor).toBe(4_800_000n);
    expect(f?.requiredMonthlyMinor).toBe(800_000n);
    expect(f?.forecastDate).toBe('2027-04-24');
    expect(f?.status).toBe('on_track');
  });

  it('заощадження йдуть на цілі за пріоритетом по черзі', () => {
    const f = forecastGoals(
      [
        goal({ id: 'low', targetMinor: 1_000_000n, priority: 5 }),
        goal({ id: 'top', targetMinor: 2_000_000n, priority: 1, deadline: d('2027-01-24') }),
      ],
      1_000_000n,
      today,
    );
    expect(f.get('top')?.forecastDate).toBe('2027-01-24');
    expect(f.get('top')?.status).toBe('on_track');
    // друга ціль чекає, поки зберемо першу: 2 + 1 = 3 місяці
    expect(f.get('low')?.forecastDate).toBe('2027-02-24');
  });

  it('не встигаємо, прострочено, без заощаджень, досягнуто', () => {
    const f = forecastGoals(
      [
        goal({ id: 'late', targetMinor: 5_000_000n, deadline: d('2027-01-24') }),
        goal({ id: 'over', targetMinor: 100n, deadline: d('2026-10-01'), priority: 4 }),
        goal({ id: 'done', targetMinor: 100n, savedMinor: 150n }),
      ],
      1_000_000n,
      today,
    );
    expect(f.get('late')?.status).toBe('behind');
    expect(f.get('late')?.requiredMonthlyMinor).toBe(2_500_000n);
    expect(f.get('over')?.status).toBe('overdue');
    expect(f.get('done')?.status).toBe('achieved');
    expect(forecastGoals([goal({ id: 'x', targetMinor: 1n })], -500n, today).get('x')?.status).toBe(
      'no_savings',
    );
    expect(forecastGoals([goal({ id: 'x', targetMinor: 1n })], null, today).get('x')?.status).toBe(
      'no_savings',
    );
  });
});

describe('цілі й внески', () => {
  it('середні заощадження за 3 повні місяці, внески — окрема дія', async () => {
    const { svc, hid, card, food, salary } = await setup();
    // вересень: +30 000 − 10 000; жовтень: +30 000 − 20 000; листопад (поточний) не рахується
    for (const [date, inc, exp] of [
      ['2026-09-10', '30000', '10000'],
      ['2026-10-10', '30000', '20000'],
      ['2026-11-10', '30000', '29000'],
    ] as const) {
      await svc.transactions.create({
        householdId: hid,
        accountId: card.id,
        type: 'income',
        amount: inc,
        categoryId: salary.id,
        localDate: date,
      });
      await svc.transactions.create({
        householdId: hid,
        accountId: card.id,
        type: 'expense',
        amount: exp,
        categoryId: food.id,
        localDate: date,
      });
    }
    const g = await svc.goals.create({
      householdId: hid,
      name: ' Подушка ',
      target: '60 000',
      deadline: '2027-05-24',
      priority: 1,
    });
    expect(g.name).toBe('Подушка');
    const { goal: after } = await svc.goals.contribute({
      householdId: hid,
      goalId: g.id,
      amount: '12 000',
    });
    expect(after.saved).toEqual(money(1_200_000n, 'UAH'));
    await svc.goals.contribute({ householdId: hid, goalId: g.id, amount: '1000', withdraw: true });

    const o = await svc.goals.overview(hid);
    // серпень без операцій не тягне середнє вниз: (20 000 + 10 000) / 2
    expect(o.savings.monthly).toEqual(money(1_500_000n, 'UAH'));
    expect(o.savings.months.map((m) => m.key)).toEqual(['2026-10', '2026-09', '2026-08']);
    const view = o.goals[0];
    expect(view?.goal.saved).toEqual(money(1_100_000n, 'UAH'));
    expect(view?.remaining).toEqual(money(4_900_000n, 'UAH'));
    expect(view?.requiredMonthly).toEqual(money(816_667n, 'UAH'));
    expect(view?.forecastDate).toBe('2027-03-24');
    expect(view?.status).toBe('on_track');
    expect(view?.progress).toBeCloseTo(0.1833, 3);

    // переказ на рахунок цілі прогрес не змінює (рішення фази 7, п. 1)
    expect((await svc.goals.contributions(hid, g.id)).map((c) => c.amount.amount)).toEqual([
      120_000_000n / 100n,
      -100_000n,
    ]);
  });

  it('валідація і архів', async () => {
    const { svc, hid } = await setup();
    expect(await reason(() => svc.goals.create({ householdId: hid, name: ' ', target: '1' }))).toBe(
      'name:required',
    );
    expect(await reason(() => svc.goals.create({ householdId: hid, name: 'X', target: '0' }))).toBe(
      'target:not_positive',
    );
    expect(
      await reason(() =>
        svc.goals.create({ householdId: hid, name: 'X', target: '1', priority: 9 }),
      ),
    ).toBe('priority:invalid');
    const g = await svc.goals.create({ householdId: hid, name: 'X', target: '100' });
    await svc.goals.update(hid, g.id, { archived: true });
    expect(
      await reason(() => svc.goals.contribute({ householdId: hid, goalId: g.id, amount: '1' })),
    ).toBe('goalId:archived');
    const o = await svc.goals.overview(hid);
    expect(o.goals).toHaveLength(0);
    expect(o.archived.map((x) => x.name)).toEqual(['X']);
  });
});

describe('регулярні платежі', () => {
  it('минула дата початку → наступна не раніше сьогодні; нагадування в день оплати', async () => {
    const { repo, svc, hid, card, video } = await setup();
    const p = await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: card.id,
      categoryId: video.id,
      merchant: 'Netflix',
      frequency: 'monthly',
      startDate: '2026-09-26',
    });
    expect(p.nextDue).toBe('2026-11-26');
    expect(repo.scheduleRecurring()).toEqual([]);
    now = '2026-11-26T07:00:00Z';
    const remind = repo.scheduleRecurring();
    expect(remind.map((o) => [o.dueDate, o.amount.amount])).toEqual([['2026-11-26', 29_900n]]);
    expect(repo.scheduleRecurring()).toEqual([]);
    expect((await svc.recurring.list(hid))[0]?.nextDue).toBe('2026-12-26');
    const pending = await svc.recurring.pending(hid);
    expect(pending.map((x) => x.payment.name)).toEqual(['Netflix']);
  });

  it('«Записати» створює транзакцію (ідемпотентно), «Пропустити» — ні', async () => {
    const { repo, svc, hid, card, video } = await setup();
    await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: card.id,
      categoryId: video.id,
      frequency: 'monthly',
      startDate: '2026-11-24',
    });
    const [occ] = repo.scheduleRecurring();
    if (!occ) throw new Error('no occurrence');
    const tx = await svc.recurring.record({ occurrenceId: occ.id });
    expect([tx.amount.amount, tx.source, tx.categoryId, tx.merchant, tx.localDate]).toEqual([
      29_900n,
      'recurring',
      video.id,
      'Netflix',
      '2026-11-24',
    ]);
    expect((await svc.recurring.record({ occurrenceId: occ.id })).id).toBe(tx.id);
    await expect(svc.recurring.skip(occ.id)).rejects.toBeInstanceOf(ConflictError);
    expect(await svc.recurring.pending(hid)).toEqual([]);
  });

  it('ручна оплата з тим самим merchant закриває нагадування (±7 днів)', async () => {
    const { svc, hid, card, video } = await setup();
    await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: card.id,
      categoryId: video.id,
      merchant: 'Netflix',
      frequency: 'monthly',
      startDate: '2026-11-27',
    });
    await svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '349',
      merchant: 'netflix',
      categoryId: video.id,
    });
    const [p] = await svc.recurring.list(hid);
    expect(p?.nextDue).toBe('2026-12-27');
    const hist = p ? await svc.recurring.history(hid, p.id) : [];
    expect(hist.map((o) => [o.dueDate, o.status])).toEqual([['2026-11-27', 'recorded']]);
  });

  it('валідація: категорія іншого типу, сума у валюті рахунку', async () => {
    const { svc, hid, card, usd, salary } = await setup();
    const base = {
      householdId: hid,
      name: 'X',
      amount: '10',
      accountId: card.id,
      frequency: 'monthly' as const,
      startDate: '2026-12-01',
    };
    expect(await reason(() => svc.recurring.create({ ...base, categoryId: salary.id }))).toBe(
      'categoryId:kind',
    );
    expect(await reason(() => svc.recurring.create({ ...base, amount: '$10' }))).toBe(
      'amount:currency_mismatch',
    );
    const p = await svc.recurring.create({ ...base, accountId: usd.id, amount: '$10' });
    expect(p.amount).toEqual(money(1000n, 'USD'));
    expect(await reason(() => svc.recurring.create({ ...base, intervalCount: 0 }))).toBe(
      'intervalCount:invalid',
    );
  });
});

describe('«заплановано» в бюджетах', () => {
  it('регулярні витрати резервують бюджет до запису; записані — стають витраченим', async () => {
    const { repo, svc, hid, card, usd, subs, video } = await setup();
    await svc.budgets.set({ householdId: hid, categoryId: null, amount: '10000' });
    await svc.budgets.set({ householdId: hid, categoryId: subs.id, amount: '1000', warnPct: 80 });
    await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: card.id,
      categoryId: video.id,
      frequency: 'monthly',
      startDate: '2026-11-24',
    });
    await svc.recurring.create({
      householdId: hid,
      name: 'iCloud',
      amount: '$3',
      accountId: usd.id,
      categoryId: subs.id,
      frequency: 'weekly',
      startDate: '2026-11-25',
    });
    let o = await svc.budgets.overview({ householdId: hid });
    const subsLine = () => o.categories.find((l) => l.category?.id === subs.id);
    // 299 + $3 × 41.5 (25.11) = 299 + 124.50
    expect(subsLine()?.committed).toEqual(money(42_350n, 'UAH'));
    expect(subsLine()?.spent).toEqual(money(0n, 'UAH'));
    expect(o.total?.committed).toEqual(money(42_350n, 'UAH'));

    const [occ] = repo.scheduleRecurring();
    if (!occ) throw new Error('no occurrence');
    await svc.recurring.record({ occurrenceId: occ.id });
    o = await svc.budgets.overview({ householdId: hid });
    expect(subsLine()?.spent).toEqual(money(29_900n, 'UAH'));
    expect(subsLine()?.committed).toEqual(money(12_450n, 'UAH'));
    expect(subsLine()?.projected).toEqual(money(42_350n, 'UAH'));
    expect(subsLine()?.status).toBe('ok');
    expect(subsLine()?.projectedStatus).toBe('ok');

    await svc.budgets.set({ householdId: hid, categoryId: subs.id, amount: '400' });
    o = await svc.budgets.overview({ householdId: hid });
    expect(subsLine()?.status).toBe('ok');
    expect(subsLine()?.projectedStatus).toBe('exceeded');
  });
});

function tx(id: string, merchant: string, date: string, amount: bigint): Transaction {
  return {
    id,
    householdId: 'h',
    accountId: 'a',
    type: 'expense',
    amount: money(amount, 'UAH'),
    baseAmount: money(amount, 'UAH'),
    fxRate: null,
    occurredAt: `${date}T10:00:00Z`,
    localDate: d(date),
    categoryId: null,
    merchant,
    note: null,
    isShared: true,
    userId: 'u',
    source: 'manual',
    receiptId: null,
    deletedAt: null,
  };
}

describe('зміни цін підписок', () => {
  it('ключ merchant нормалізується', () => {
    expect(merchantKey(' NETFLIX.com ')).toBe('netflix com');
    expect(merchantKey('Київстар')).toBe('київстар');
  });

  it('щомісячна серія з новою сумою → попередження', () => {
    const changes = detectPriceChanges([
      tx('1', 'Netflix', '2026-08-26', 29_900n),
      tx('2', 'netflix', '2026-09-26', 29_900n),
      tx('3', 'NETFLIX', '2026-10-26', 29_900n),
      tx('4', 'Netflix', '2026-11-25', 34_900n),
    ]);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      key: 'netflix',
      period: 'monthly',
      previous: money(29_900n, 'UAH'),
      current: money(34_900n, 'UAH'),
      changedOn: '2026-11-25',
      transactionId: '4',
    });
  });

  it('супермаркет, нерегулярні інтервали, стабільна ціна — без попереджень', () => {
    expect(
      detectPriceChanges([
        tx('1', 'АТБ', '2026-11-01', 45_000n),
        tx('2', 'АТБ', '2026-11-03', 12_000n),
        tx('3', 'АТБ', '2026-11-10', 80_000n),
      ]),
    ).toEqual([]);
    expect(
      detectPriceChanges([
        tx('1', 'Spotify', '2026-09-01', 18_900n),
        tx('2', 'Spotify', '2026-10-01', 18_900n),
        tx('3', 'Spotify', '2026-11-01', 18_900n),
      ]),
    ).toEqual([]);
    // ціна «плаває» — це не підписка з фіксованою ціною
    expect(
      detectPriceChanges([
        tx('1', 'Таксі', '2026-09-01', 18_000n),
        tx('2', 'Таксі', '2026-10-01', 21_000n),
        tx('3', 'Таксі', '2026-11-01', 25_000n),
      ]),
    ).toEqual([]);
  });

  it('щотижневі і річні', () => {
    expect(
      detectPriceChanges([
        tx('1', 'Газета', '2026-11-03', 2_000n),
        tx('2', 'Газета', '2026-11-10', 2_000n),
        tx('3', 'Газета', '2026-11-17', 2_500n),
      ])[0]?.period,
    ).toBe('weekly');
    expect(
      detectPriceChanges([
        tx('1', 'Домен', '2025-11-20', 50_000n),
        tx('2', 'Домен', '2026-11-20', 60_000n),
      ])[0]?.period,
    ).toBe('yearly');
  });

  it('сервіс повʼязує зміну з регулярним платежем за merchant', async () => {
    const { svc, hid, card, video } = await setup();
    const p = await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: card.id,
      categoryId: video.id,
      merchant: 'Netflix',
      frequency: 'monthly',
      startDate: '2026-12-26',
    });
    for (const [date, amount] of [
      ['2026-08-26', '299'],
      ['2026-09-26', '299'],
      ['2026-10-26', '299'],
      ['2026-11-24', '349'],
    ] as const)
      await svc.transactions.create({
        householdId: hid,
        accountId: card.id,
        type: 'expense',
        amount,
        merchant: 'Netflix',
        localDate: date,
      });
    const changes = await svc.recurring.priceChanges({ householdId: hid, since: d('2026-11-18') });
    expect(changes.map((c) => [c.merchant, c.paymentId])).toEqual([['Netflix', p.id]]);
    expect(await svc.recurring.priceChanges({ householdId: hid, since: d('2026-11-25') })).toEqual(
      [],
    );
  });
});

describe('щотижневий дайджест', () => {
  it('понеділок тижня', () => {
    expect(weekStartOf(d('2026-11-29'))).toBe('2026-11-23');
    expect(weekStartOf(d('2026-11-23'))).toBe('2026-11-23');
  });

  it('витрати тижня проти минулого, топ категорій, платежі наступного тижня, інсайт', async () => {
    const { svc, hid, card, food, video } = await setup();
    now = '2026-11-29T18:00:00Z';
    const add = (date: string, amount: string, categoryId: string) =>
      svc.transactions.create({
        householdId: hid,
        accountId: card.id,
        type: 'expense',
        amount,
        categoryId,
        localDate: date,
      });
    await add('2026-11-17', '1000', food.id);
    await add('2026-11-24', '1500', food.id);
    await add('2026-11-28', '300', video.id);
    await svc.recurring.create({
      householdId: hid,
      name: 'Оренда',
      amount: '15000',
      accountId: card.id,
      frequency: 'monthly',
      startDate: '2026-12-01',
    });
    const g = await svc.goals.create({ householdId: hid, name: 'Відпустка', target: '20000' });
    await svc.goals.contribute({ householdId: hid, goalId: g.id, amount: '5000' });

    const digest = await svc.digest.weekly({ householdId: hid });
    expect([digest.from, digest.to]).toEqual(['2026-11-23', '2026-11-30']);
    expect(digest.expense).toEqual(money(180_000n, 'UAH'));
    expect(digest.previousExpense).toEqual(money(100_000n, 'UAH'));
    expect(digest.expenseChangePct).toBe(80);
    expect(digest.topCategories.map((c) => c.name)).toEqual(['Продукти', 'Підписки']);
    expect(digest.upcoming.map((u) => [u.payment.name, u.dueDate])).toEqual([
      ['Оренда', '2026-12-01'],
    ]);
    expect(digest.goals.map((x) => x.progress)).toEqual([0.25]);
    expect(digest.insight).toMatchObject({ kind: 'category_up', name: 'Продукти', pct: 50 });
  });

  it('інсайт: спад, якщо зростань немає; дрібниці ігноруються', () => {
    const cat = (id: string, minor: bigint) => ({
      categoryId: id,
      name: id,
      icon: null,
      total: money(minor, 'UAH'),
      count: 1,
      share: 0,
      children: [],
    });
    expect(digestInsight([cat('a', 500n)], [cat('a', 1000n)], 500n)?.kind).toBe('category_down');
    expect(digestInsight([cat('a', 1005n)], [cat('a', 1000n)], 100_000n)).toBeNull();
    expect(digestInsight([], [], 0n)).toBeNull();
  });
});

export type { LocalDate };
