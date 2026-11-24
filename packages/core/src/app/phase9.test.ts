import { describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError, ValidationError } from './errors.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';

const NOW = '2026-11-24T08:00:00Z';

async function setup() {
  const clock = () => NOW;
  const repo = createMemoryRepository({ clock });
  const svc = createFinanceServices(repo, clock);
  const hid = await svc.households.create({ name: 'Сімʼя', displayName: 'Макс' });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
    openingBalance: '1000',
  });
  const cafe = await svc.categories.create({ householdId: hid, name: 'Кафе' });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
  });
  return { svc, hid, card, cafe, salary };
}

describe('фаза 9: дії порадника', () => {
  it('пропозиція бюджету нічого не змінює до підтвердження; підтвердження — один раз', async () => {
    const { svc, hid, cafe } = await setup();
    const a = await svc.advisor.proposeBudget({
      householdId: hid,
      category: 'кафе',
      amount: '3 000',
    });
    expect(a).toMatchObject({ kind: 'budget', status: 'pending' });
    expect(a.summary).toBe('Ліміт бюджету «Кафе» на листопад 2026: 3\u00a0000\u00a0грн');
    expect(await svc.budgets.list(hid)).toHaveLength(0);
    expect(await svc.advisor.pending(hid)).toHaveLength(1);
    const done = await svc.advisor.confirm(hid, a.id);
    expect(done.status).toBe('confirmed');
    const budgets = await svc.budgets.list(hid);
    expect(budgets.map((b) => [b.categoryId, b.id])).toEqual([[cafe.id, done.resultId]]);
    const line = (await svc.budgets.overview({ householdId: hid })).categories[0];
    expect(line?.limit.amount).toBe(300000n);
    await expect(svc.advisor.confirm(hid, a.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(svc.advisor.cancel(hid, a.id)).rejects.toBeInstanceOf(ConflictError);
    expect(await svc.advisor.pending(hid)).toHaveLength(0);
  });

  it('ціль: підтвердження створює, скасування — ні; валідація', async () => {
    const { svc, hid } = await setup();
    const g = await svc.advisor.proposeGoal({
      householdId: hid,
      name: 'Ноутбук',
      target: '60000',
      deadline: '2027-05-01',
      isShared: false,
    });
    expect(g.summary).toBe(
      'Ціль «Ноутбук»: 60\u00a0000\u00a0грн, до 01.05.2027, пріоритет 3, особиста',
    );
    const c = await svc.advisor.proposeGoal({ householdId: hid, name: 'Авто', target: '1' });
    await svc.advisor.cancel(hid, c.id);
    await svc.advisor.confirm(hid, g.id);
    const goals = (await svc.goals.overview(hid)).goals;
    expect(goals.map((x) => [x.goal.name, x.goal.isShared])).toEqual([['Ноутбук', false]]);
    await expect(
      svc.advisor.proposeBudget({ householdId: hid, category: 'Зарплата', amount: '1' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      svc.advisor.proposeBudget({ householdId: hid, category: null, amount: '-5' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      svc.advisor.proposeGoal({ householdId: hid, name: 'X', target: '1', deadline: '31.02' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(svc.advisor.confirm(hid, 'nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('історія: останні N повідомлень хронологічно, очищення', async () => {
    const { svc, hid } = await setup();
    for (let i = 0; i < 12; i++)
      await svc.advisor.record({
        householdId: hid,
        role: i % 2 ? 'assistant' : 'user',
        content: `m${String(i)}`,
        scope: null,
        channel: 'web',
      });
    expect((await svc.advisor.history(hid, 10)).map((m) => m.content)).toEqual(
      Array.from({ length: 10 }, (_, i) => `m${String(i + 2)}`),
    );
    await svc.advisor.clearHistory(hid);
    expect(await svc.advisor.history(hid)).toHaveLength(0);
  });
});

describe('фаза 9: місячний дайджест', () => {
  it('за замовчуванням — щойно завершений місяць, з MoM/YoY, топ-3, бюджетами', async () => {
    const { svc, hid, card, cafe, salary } = await setup();
    const tx = (
      type: 'expense' | 'income',
      amount: string,
      localDate: string,
      categoryId: string,
      merchant: string | null = null,
    ) =>
      svc.transactions.create({
        householdId: hid,
        accountId: card.id,
        type,
        amount,
        localDate,
        categoryId,
        merchant,
      });
    await tx('expense', '400', '2025-10-10', cafe.id);
    await tx('expense', '500', '2026-09-10', cafe.id);
    await tx('income', '20000', '2026-10-05', salary.id);
    await tx('expense', '800', '2026-10-12', cafe.id, 'Кавʼярня');
    await tx('expense', '9999', '2026-11-02', cafe.id);
    await svc.budgets.set({
      householdId: hid,
      categoryId: cafe.id,
      amount: '1000',
      monthKey: '2026-10',
    });
    const d = await svc.digest.monthly({ householdId: hid });
    expect(d.month.key).toBe('2026-10');
    expect([d.income.amount, d.expense.amount, d.net.amount]).toEqual([2000000n, 80000n, 1920000n]);
    expect(d.vsPrevious.expense.previous.amount).toBe(50000n);
    expect(d.vsYearAgo.expense.previous.amount).toBe(40000n);
    expect(d.topCategories.map((c) => c.name)).toEqual(['Кафе']);
    expect(d.merchants.map((m) => m.merchant)).toEqual(['Кавʼярня']);
    expect(d.budgets.map((b) => b.usedPct)).toEqual([80]);
  });
});
