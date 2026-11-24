import {
  type FinanceServices,
  type Household,
  createFinanceServices,
  createMemoryRepository,
} from '@crab/core';

/**
 * Демо-household для тестів порадника, eval і веб-тестів: два місяці історії, торішній місяць,
 * бюджети, ціль, регулярний платіж. Усе — через публічні сервіси ядра (in-memory).
 */
export const ADVISOR_DEMO_NOW = '2026-11-24T10:00:00Z';

export interface AdvisorDemo {
  readonly services: FinanceServices;
  readonly householdId: string;
  readonly household: Household;
}

export async function createAdvisorDemo(now: string = ADVISOR_DEMO_NOW): Promise<AdvisorDemo> {
  const clock = () => now;
  const repo = createMemoryRepository({ fxRates: { 'USD/UAH': '41.5', 'EUR/UAH': '45' }, clock });
  const svc = createFinanceServices(repo, clock);
  const hid = await svc.households.create({ name: 'Сімʼя Лісових', displayName: 'Макс' });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Монобанк',
    type: 'card',
    currency: 'UAH',
    openingBalance: '15 000',
  });
  const cash = await svc.accounts.create({
    householdId: hid,
    name: 'Готівка',
    type: 'cash',
    currency: 'UAH',
    openingBalance: '2 000',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
    openingBalance: '500',
  });
  const cat = async (name: string, parent?: string, kind: 'expense' | 'income' = 'expense') =>
    (
      await svc.categories.create({
        householdId: hid,
        name,
        kind,
        ...(parent ? { parentId: parent } : {}),
      })
    ).id;
  const food = await cat('Їжа');
  const groceries = await cat('Продукти', food);
  const cafe = await cat('Кафе й ресторани', food);
  const transport = await cat('Транспорт');
  const taxi = await cat('Таксі', transport);
  const clothes = await cat('Одяг і взуття');
  const subs = await cat('Підписки');
  const salary = await cat('Зарплата', undefined, 'income');

  const tx = (
    type: 'expense' | 'income',
    amount: string,
    localDate: string,
    categoryId: string,
    merchant: string | null = null,
    accountId = card.id,
    isShared = true,
  ) =>
    svc.transactions.create({
      householdId: hid,
      accountId,
      type,
      amount,
      localDate,
      categoryId,
      merchant,
      isShared,
    });

  // Листопад 2025 (для YoY)
  await tx('expense', '2 100', '2025-11-08', groceries, 'Сільпо');
  await tx('expense', '650', '2025-11-15', cafe, 'Пузата Хата');
  // Вересень 2026
  await tx('income', '42 000', '2026-09-05', salary);
  await tx('expense', '3 900', '2026-09-07', groceries, 'Сільпо');
  await tx('expense', '900', '2026-09-19', taxi, 'Uklon');
  // Жовтень 2026
  await tx('income', '42 000', '2026-10-05', salary);
  await tx('expense', '4 200', '2026-10-04', groceries, 'Сільпо');
  await tx('expense', '1 150', '2026-10-12', groceries, 'АТБ', cash.id);
  await tx('expense', '980', '2026-10-18', cafe, 'Пузата Хата');
  await tx('expense', '640', '2026-10-21', taxi, 'Uklon');
  await tx('expense', '2 300', '2026-10-25', clothes, 'Intertop');
  await tx('expense', '299', '2026-10-28', subs, 'Netflix');
  // Листопад 2026
  await tx('income', '45 000', '2026-11-05', salary);
  await tx('expense', '3 800', '2026-11-02', groceries, 'Сільпо');
  await tx('expense', '1 420', '2026-11-09', groceries, 'АТБ', cash.id);
  await tx('expense', '2 450', '2026-11-14', cafe, 'Пузата Хата');
  await tx('expense', '1 100', '2026-11-16', cafe, 'Сушия', card.id, false);
  await tx('expense', '1 280', '2026-11-18', taxi, 'Uklon');
  await tx('expense', '6 900', '2026-11-20', clothes, 'Intertop');
  await tx('expense', '299', '2026-11-22', subs, 'Netflix');

  await svc.budgets.set({
    householdId: hid,
    categoryId: food,
    amount: '9 000',
    monthKey: '2026-10',
  });
  await svc.budgets.set({
    householdId: hid,
    categoryId: clothes,
    amount: '5 000',
    monthKey: '2026-11',
  });
  await svc.budgets.set({
    householdId: hid,
    categoryId: null,
    amount: '25 000',
    monthKey: '2026-10',
  });
  await svc.goals.create({
    householdId: hid,
    name: 'Відпустка в Карпатах',
    target: '40 000',
    deadline: '2027-06-30',
    accountId: usd.id,
  });
  await svc.recurring.create({
    householdId: hid,
    name: 'Оренда',
    amount: '18 000',
    accountId: card.id,
    categoryId: null,
    frequency: 'monthly',
    startDate: '2026-12-01',
  });
  await svc.recurring.create({
    householdId: hid,
    name: 'Netflix',
    amount: '299',
    accountId: card.id,
    categoryId: subs,
    frequency: 'monthly',
    startDate: '2026-11-28',
  });
  const household = (await svc.households.list()).find((h) => h.id === hid);
  if (!household) throw new Error('demo household missing');
  return { services: svc, householdId: hid, household };
}
