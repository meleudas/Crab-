import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { memoryServices, renderApp, seedHousehold } from './test/render';

const nb = (s: string | null | undefined) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');

async function seedSavings(
  services: ReturnType<typeof memoryServices>['services'],
  hid: string,
  accountId: string,
) {
  for (const m of ['08', '09', '10']) {
    await services.transactions.create({
      householdId: hid,
      accountId,
      type: 'income',
      amount: '30000',
      localDate: `2026-${m}-05`,
    });
    await services.transactions.create({
      householdId: hid,
      accountId,
      type: 'expense',
      amount: '10000',
      localDate: `2026-${m}-10`,
    });
  }
}

describe('web: фаза 7', () => {
  it('цілі: створення, прогноз за заощадженнями, «Внесок» і «Зняти», історія', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid, card } = await seedHousehold(services);
    await seedSavings(services, hid, card.id);
    renderApp(services, '/goals');
    const list = await screen.findByRole('region', { name: 'Цілі накопичень' });
    expect(nb((await within(list).findByText(/Середні заощадження/)).textContent)).toMatch(
      /Середні заощадження: 20 000.*\/міс \(за 3 міс\.\)/,
    );
    expect(within(list).getByText('Ще немає цілей — створіть першу праворуч.')).toBeTruthy();

    const form = screen.getByRole('form', { name: 'Нова ціль' });
    await user.type(within(form).getByLabelText('Назва'), 'Подушка безпеки');
    await user.type(within(form).getByLabelText('Сума цілі, UAH'), '90000');
    await user.type(within(form).getByLabelText('Дедлайн (необовʼязково)'), '2027-03-31');
    await user.selectOptions(within(form).getByLabelText('Пріоритет (1 — найвищий)'), '1');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));

    const bar = await within(list).findByRole('progressbar', { name: 'Подушка безпеки' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    // 90 000 за 20 000/міс — 5 місяців (квітень 2027) пізніше за дедлайн 31.03.2027
    expect(nb(list.textContent)).toContain('⚠️ не встигаємо');
    expect(nb(list.textContent)).toContain('прогноз: квітень 2027');
    expect(nb(list.textContent)).toMatch(/треба 18 000.*\/міс/);

    await user.click(within(list).getByRole('button', { name: '➕ Внесок' }));
    const add = within(list).getByRole('form', { name: 'Внесок: Подушка безпеки' });
    await user.type(within(add).getByLabelText('Сума, UAH'), '10000');
    await user.click(within(add).getByRole('button', { name: 'Внесок' }));
    expect(nb((await screen.findByRole('status')).textContent)).toMatch(
      /Внесено 10 000.* у «Подушка безпеки»/,
    );
    await waitFor(() => {
      expect(bar.getAttribute('aria-valuenow')).toBe('11');
    });
    expect(nb(list.textContent)).toContain('✅ встигаємо');

    await user.click(within(list).getByRole('button', { name: '➖ Зняти' }));
    const take = within(list).getByRole('form', { name: 'Зняти: Подушка безпеки' });
    await user.type(within(take).getByLabelText('Сума, UAH'), '1000');
    await user.click(within(take).getByRole('button', { name: 'Зняти' }));
    await waitFor(() => {
      expect(bar.getAttribute('aria-valuenow')).toBe('10');
    });
    const overview = await services.goals.overview(hid);
    expect(overview.goals[0]?.goal.saved.amount).toBe(900_000n);

    await user.click(within(list).getByRole('button', { name: 'Внески (2)' }));
    const history = await within(list).findByRole('list', { name: 'Внески: Подушка безпеки' });
    await waitFor(() => {
      expect(within(history).getAllByRole('listitem')).toHaveLength(2);
    });
    expect(nb(history.textContent)).toMatch(/\+10 000/);
    expect(nb(history.textContent)).toMatch(/-1 000|−1 000/);
  });

  it('регулярні платежі: створення, «Записати» / «Пропустити», резерв у бюджеті, зміна ціни', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid, card, groceries } = await seedHousehold(services);
    const subs = await services.categories.create({
      householdId: hid,
      name: 'Підписки',
      icon: '📺',
    });
    await services.budgets.set({
      householdId: hid,
      categoryId: subs.id,
      amount: '1000',
      monthKey: '2026-11',
    });
    // історія Spotify: 189 тричі, потім 219
    for (const [d, a] of [
      ['2026-08-15', '189'],
      ['2026-09-15', '189'],
      ['2026-10-15', '189'],
      ['2026-11-15', '219'],
    ] as const)
      await services.transactions.create({
        householdId: hid,
        accountId: card.id,
        type: 'expense',
        amount: a,
        merchant: 'Spotify',
        categoryId: subs.id,
        localDate: d,
      });
    await services.recurring.create({
      householdId: hid,
      name: 'Spotify',
      amount: '189',
      accountId: card.id,
      categoryId: subs.id,
      merchant: 'Spotify',
      frequency: 'monthly',
      startDate: '2026-12-15',
    });
    await services.recurring.create({
      householdId: hid,
      name: 'Продуктовий набір',
      amount: '500',
      accountId: card.id,
      categoryId: groceries.id,
      frequency: 'weekly',
      startDate: '2026-11-24',
    });

    renderApp(services, '/payments');
    const form = await screen.findByRole('form', { name: 'Новий платіж' });
    await user.type(within(form).getByLabelText('Назва'), 'Netflix');
    await user.type(within(form).getByLabelText('Сума'), '299');
    await user.selectOptions(within(form).getByLabelText('Категорія'), subs.id);
    await user.type(
      within(form).getByLabelText('Продавець (для автозакриття і змін ціни)'),
      'Netflix',
    );
    const start = within(form).getByLabelText('Дата першої оплати');
    await user.clear(start);
    await user.type(start, '2026-11-24');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    const list = await screen.findByRole('region', { name: 'Регулярні платежі' });
    expect(await within(list).findByText('Netflix')).toBeTruthy();
    expect(nb(list.textContent)).toContain('щомісяця · Картка');

    // розклад на сьогодні → два випадки чекають рішення
    repo.scheduleRecurring();
    await user.click(screen.getByRole('link', { name: 'Бюджети' }));
    const budgets = await screen.findByRole('region', { name: 'Бюджети місяця' });
    // 219 витрачено + 299 Netflix (24.11) заплановано
    expect(nb((await within(budgets).findByText(/заплановано ще/)).textContent)).toMatch(
      /заплановано ще 299.*з плановими платежами: 518.*у межах/,
    );
    await user.click(screen.getByRole('link', { name: 'Платежі' }));
    const pending = await screen.findByRole('region', { name: 'Чекають на рішення' });
    const rows = within(pending).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    const netflix = rows.find((r) => r.textContent.includes('Netflix'));
    const box = rows.find((r) => r.textContent.includes('Продуктовий набір'));
    if (!netflix || !box) throw new Error('no rows');
    await user.click(within(netflix).getByRole('button', { name: '✅ Записати' }));
    expect(nb((await screen.findByRole('status')).textContent)).toMatch(/Записано: Netflix — 299/);
    await user.click(within(box).getByRole('button', { name: '⏭ Пропустити' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Чекають на рішення' })).toBeNull();
    });
    const txs = (await services.transactions.list({ householdId: hid })).items;
    expect(txs.filter((t) => t.source === 'recurring').map((t) => t.amount.amount)).toEqual([
      29_900n,
    ]);

    // зміна ціни → «Оновити суму»
    const prices = screen.getByRole('region', { name: 'Зміни цін підписок' });
    expect(nb((await within(prices).findByText(/Spotify:/)).textContent)).toMatch(
      /Spotify: 189.* → 219.* \(щомісяця, \+16%\), з 15 листопада/,
    );
    await user.click(within(prices).getByRole('button', { name: '🔄 Оновити суму' }));
    await waitFor(async () => {
      const spotify = (await services.recurring.list(hid)).find((p) => p.name === 'Spotify');
      expect(spotify?.amount.amount).toBe(21_900n);
    });
    await waitFor(() => {
      expect(within(prices).queryByRole('button', { name: '🔄 Оновити суму' })).toBeNull();
    });
    const upcoming = screen.getByRole('region', { name: 'Найближчі 30 днів' });
    expect(nb(upcoming.textContent)).toMatch(/15 грудня · Spotify — 219/);
  });

  it('налаштування Telegram: нагадування про платежі і тижневий дайджест', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid } = await seedHousehold(services);
    renderApp(services, '/settings');
    const section = await screen.findByRole('region', { name: 'Telegram-бот' });
    const reminders = within(section).getByLabelText<HTMLInputElement>(
      'Нагадування про мої регулярні платежі',
    );
    const digest = within(section).getByLabelText<HTMLInputElement>('Щотижневий дайджест');
    await waitFor(() => {
      expect(reminders.disabled).toBe(false);
    });
    expect(reminders.checked).toBe(true);
    expect(digest.checked).toBe(true);
    await user.click(digest);
    await waitFor(async () => {
      expect((await services.households.settings(hid)).weeklyDigest).toBe(false);
    });
    await waitFor(() => {
      expect(reminders.disabled).toBe(false);
    });
    await user.click(reminders);
    await waitFor(async () => {
      const s = await services.households.settings(hid);
      expect([s.recurringReminders, s.weeklyDigest, s.budgetAlerts]).toEqual([false, false, true]);
    });
  });
});
