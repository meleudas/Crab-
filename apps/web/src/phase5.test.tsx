import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { memoryServices, renderApp, seedHousehold } from './test/render';

describe('web: фаза 5 у налаштуваннях Telegram', () => {
  it('алерти бюджетів вмикаються/вимикаються', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid } = await seedHousehold(services);
    renderApp(services, '/settings');
    const section = await screen.findByRole('region', { name: 'Telegram-бот' });
    const box = within(section).getByLabelText<HTMLInputElement>(
      'Сповіщення про ліміти і зміни цін підписок у Telegram',
    );
    await waitFor(() => {
      expect(box.disabled).toBe(false);
    });
    expect(box.checked).toBe(true);
    await user.click(box);
    await waitFor(async () => {
      expect((await services.households.settings(hid)).budgetAlerts).toBe(false);
    });
  });

  it('мої правила категорій: список і видалення', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid, groceries } = await seedHousehold(services);
    await services.categories.learnRule(hid, 'кава', groceries.id);
    renderApp(services, '/settings');
    const rules = await screen.findByLabelText('Мої правила категорій');
    expect(await within(rules).findByText('Їжа › Продукти')).toBeTruthy();
    expect(within(rules).getByText(/«кава»/)).toBeTruthy();
    await user.click(within(rules).getByRole('button', { name: 'Видалити правило «кава»' }));
    expect(await within(rules).findByText('Правил ще немає.')).toBeTruthy();
    expect(await services.categories.rules(hid)).toEqual([]);
  });

  it('у списку транзакцій видно, що запис зроблено голосом у Telegram', async () => {
    const { services } = memoryServices();
    const { hid, card, groceries } = await seedHousehold(services);
    await services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '640',
      categoryId: groceries.id,
      source: 'telegram_voice',
      localDate: '2026-11-24',
    });
    renderApp(services, '/transactions');
    expect(await screen.findByText(/🎙 голосом/)).toBeTruthy();
  });
});
