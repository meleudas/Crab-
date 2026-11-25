import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { localAdvisorClient } from './test/advisor';
import { memoryServices, renderApp, seedHousehold } from './test/render';
import type { AdvisorClient } from './lib/advisor';
import { AdvisorUnavailableError } from './lib/advisor';
import { createMemoryLiveUpdates } from '@crab/core';

const nb = (s: string | null | undefined) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');

async function seed() {
  const { repo, services } = memoryServices();
  const { hid, card, groceries } = await seedHousehold(services);
  const taxi = await services.categories.create({ householdId: hid, name: 'Таксі' });
  const tx = (amount: string, localDate: string, categoryId: string, merchant: string) =>
    services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount,
      localDate,
      categoryId,
      merchant,
    });
  await tx('1000', '2026-10-03', groceries.id, 'Сільпо');
  await tx('1200', '2026-11-02', groceries.id, 'Сільпо');
  await tx('320', '2026-11-12', taxi.id, 'Uklon');
  return { repo, services, hid };
}

describe('web: фаза 9 — порадник', () => {
  it('питання → відповідь з періодом і фільтрами; пропозиція бюджету → «Підтвердити»', async () => {
    const { services, hid } = await seed();
    const user = userEvent.setup();
    renderApp(services, '/advisor', createMemoryLiveUpdates(), localAdvisorClient(services));
    expect(await screen.findByRole('heading', { name: 'AI-порадник' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Порадник' }).className).toContain('active');

    // підказка-приклад підставляє питання
    await user.click(
      await screen.findByRole('button', { name: 'Скільки ми витратили цього місяця?' }),
    );
    await user.click(screen.getByRole('button', { name: 'Запитати' }));
    const scope = await screen.findByTestId('advisor-scope');
    expect(nb(scope.textContent)).toBe(
      '📅 Період: листопад 2026 (01.11.2026–30.11.2026); фільтри: немає; валюта: UAH',
    );
    const messages = screen.getAllByTestId('advisor-message');
    expect(nb(messages[0]?.textContent)).toBe('Скільки ми витратили цього місяця?');
    expect(nb(messages[1]?.textContent)).toContain('Витрати: 1 520 грн, доходи: 0 грн');

    const input = screen.getByLabelText('Ваше питання');
    await user.type(input, 'Постав бюджет на таксі 1500');
    await user.click(screen.getByRole('button', { name: 'Запитати' }));
    const card = await screen.findByRole('group', { name: 'Пропозиція порадника' });
    expect(nb(card.textContent)).toContain('Ліміт бюджету «Таксі» на листопад 2026: 1 500 грн');
    expect(await services.budgets.list(hid)).toHaveLength(0);
    await user.click(within(card).getByRole('button', { name: '✅ Підтвердити' }));
    expect(await screen.findByText(/^Бюджет збережено: Ліміт бюджету «Таксі»/)).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: 'Пропозиція порадника' })).toBeNull();
    });
    const line = (await services.budgets.overview({ householdId: hid })).categories[0];
    expect(line?.limit.amount).toBe(150_000n);

    await user.click(screen.getByRole('button', { name: 'Очистити історію' }));
    expect(await screen.findByText('Почніть з питання, наприклад:')).toBeTruthy();
  });

  it('ліміт вичерпано — банер і відповідь без AI; сервіс недоступний — помилка', async () => {
    const { repo, services, hid } = await seed();
    await services.households.setAiDailyLimit(hid, 0.5);
    repo.recordAiCost(hid, 0.5);
    const user = userEvent.setup();
    const { unmount } = renderApp(
      services,
      '/advisor',
      createMemoryLiveUpdates(),
      localAdvisorClient(services),
    );
    await user.type(await screen.findByLabelText('Ваше питання'), 'Скільки на таксі?');
    await user.click(screen.getByRole('button', { name: 'Запитати' }));
    expect(await screen.findByText(/^Денний ліміт AI household вичерпано/)).toBeTruthy();
    expect(nb(screen.getAllByTestId('advisor-message')[1]?.textContent)).toContain(
      'Денний ліміт AI для household вичерпано',
    );
    unmount();

    const down: AdvisorClient = { ask: () => Promise.reject(new AdvisorUnavailableError(503)) };
    renderApp(services, '/advisor', createMemoryLiveUpdates(), down);
    await user.type(await screen.findByLabelText('Ваше питання'), 'Привіт?');
    await user.click(screen.getByRole('button', { name: 'Запитати' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Порадник зараз недоступний. Спробуйте трохи пізніше.',
    );
  });
});
