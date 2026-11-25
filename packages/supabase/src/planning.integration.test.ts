/**
 * Фаза 7 проти локального Supabase: цілі й внески, регулярні платежі (розклад, «Записати» /
 * «Пропустити», автозакриття ручною оплатою), «заплановано» в бюджетах, зміни цін, налаштування.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY.
 */
import { randomUUID } from 'node:crypto';
import {
  ConflictError,
  type FinanceServices,
  ForbiddenError,
  addDays,
  createFinanceServices,
  money,
  today,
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
  const email = `it7-${randomUUID()}@example.test`;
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

describe.skipIf(!enabled)('Фаза 7: цілі й регулярні платежі (інтеграція)', () => {
  let svc: FinanceServices;
  let stranger: FinanceServices;
  let hid: string;
  let cardId: string;
  let subsId: string;
  const day = today('Europe/Kyiv');

  async function runSchedules() {
    if (!url || !serviceKey) throw new Error('env');
    const service = createClient(url, serviceKey, { auth: { persistSession: false } });
    const { error } = await service.rpc('bot_run_schedules' as never);
    if (error) throw new Error(error.message);
  }

  beforeAll(async () => {
    svc = createFinanceServices(createSupabaseFinanceRepository(await signedInClient()));
    stranger = createFinanceServices(createSupabaseFinanceRepository(await signedInClient()));
    hid = await svc.households.create({ name: 'Фаза 7', displayName: 'Тест' });
    cardId = (
      await svc.accounts.create({
        householdId: hid,
        name: 'Картка',
        type: 'card',
        currency: 'UAH',
        openingBalance: '10000',
      })
    ).id;
    subsId = (await svc.categories.create({ householdId: hid, name: 'Підписки' })).id;
  });

  it('ціль, внесок і зняття, прогноз; чужий не бачить', async () => {
    const g = await svc.goals.create({
      householdId: hid,
      name: 'Подушка',
      target: '50000',
      deadline: addDays(day, 200),
      accountId: cardId,
      priority: 1,
    });
    await svc.goals.contribute({ householdId: hid, goalId: g.id, amount: '5000' });
    const { goal } = await svc.goals.contribute({
      householdId: hid,
      goalId: g.id,
      amount: '1000',
      withdraw: true,
    });
    expect(goal.saved).toEqual(money(400_000n, 'UAH'));
    const o = await svc.goals.overview(hid);
    expect(o.goals[0]?.remaining).toEqual(money(4_600_000n, 'UAH'));
    expect(o.goals[0]?.requiredMonthly).not.toBeNull();
    expect(o.goals[0]?.status).toBe('no_savings'); // історії ще немає
    const list = await svc.goals.contributions(hid, g.id);
    expect(list).toHaveLength(2);
    expect(await stranger.goals.contributions(hid, g.id).catch(() => [])).toEqual([]);
    await expect(stranger.goals.overview(hid)).rejects.toThrow();
    await svc.goals.update(hid, g.id, { archived: true });
    expect((await svc.goals.overview(hid)).archived).toHaveLength(1);
  });

  it('платіж: резерв бюджету, нагадування, «Записати», «Пропустити»', async () => {
    await svc.budgets.set({ householdId: hid, categoryId: subsId, amount: '1000' });
    const p = await svc.recurring.create({
      householdId: hid,
      name: 'Netflix',
      amount: '299',
      accountId: cardId,
      categoryId: subsId,
      frequency: 'weekly',
      startDate: day,
    });
    expect(p.nextDue).toBe(day);
    const before = (
      await svc.budgets.overview({ householdId: hid, from: day, to: addDays(day, 1) })
    ).categories[0];
    expect(before?.committed).toEqual(money(29_900n, 'UAH'));

    await runSchedules();
    const [pending] = await svc.recurring.pending(hid);
    expect(pending?.payment.id).toBe(p.id);
    if (!pending) throw new Error('no occurrence');
    const tx = await svc.recurring.record({ occurrenceId: pending.occurrence.id });
    expect([tx.source, tx.amount.amount, tx.localDate]).toEqual(['recurring', 29_900n, day]);
    expect((await svc.recurring.record({ occurrenceId: pending.occurrence.id })).id).toBe(tx.id);
    await expect(svc.recurring.skip(pending.occurrence.id)).rejects.toBeInstanceOf(ConflictError);
    const after = (await svc.budgets.overview({ householdId: hid, from: day, to: addDays(day, 1) }))
      .categories[0];
    expect(after?.committed).toEqual(money(0n, 'UAH'));
    expect(after?.spent).toEqual(money(29_900n, 'UAH'));
    expect((await svc.recurring.list(hid))[0]?.nextDue).toBe(addDays(day, 7));
    await expect(
      stranger.recurring.record({ occurrenceId: pending.occurrence.id }),
    ).rejects.toThrow();
  });

  it('ручна оплата закриває нагадування; зміна ціни знаходиться', async () => {
    const p = await svc.recurring.create({
      householdId: hid,
      name: 'Spotify',
      amount: '189',
      accountId: cardId,
      categoryId: subsId,
      merchant: 'Spotify',
      frequency: 'monthly',
      startDate: addDays(day, 3),
    });
    for (const [offset, amount] of [
      [-90, '189'],
      [-60, '189'],
      [-30, '189'],
      [0, '219'],
    ] as const) {
      await svc.transactions.create({
        householdId: hid,
        accountId: cardId,
        type: 'expense',
        amount,
        merchant: 'Spotify',
        categoryId: subsId,
        localDate: addDays(day, offset),
      });
    }
    const hist = await svc.recurring.history(hid, p.id);
    expect(hist.map((o) => o.status)).toEqual(['recorded']);
    const changes = await svc.recurring.priceChanges({ householdId: hid, since: day });
    expect(
      changes.map((c) => [c.merchant, c.previous.amount, c.current.amount, c.paymentId]),
    ).toEqual([['Spotify', 18_900n, 21_900n, p.id]]);
    await svc.recurring.update(hid, p.id, { amount: '219' });
    expect((await svc.recurring.list(hid)).find((x) => x.id === p.id)?.amount).toEqual(
      money(21_900n, 'UAH'),
    );
  });

  it('налаштування сповіщень', async () => {
    await svc.households.setNotificationPrefs(hid, { digest: false, recurring: false });
    const s = await svc.households.settings(hid);
    expect([s.budgetAlerts, s.recurringReminders, s.weeklyDigest]).toEqual([true, false, false]);
    await expect(
      stranger.households.setNotificationPrefs(hid, { budget: false }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
