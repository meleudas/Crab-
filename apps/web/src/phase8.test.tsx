import { createMemoryLiveUpdates } from '@crab/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { choose, memoryServices, renderApp, seedHousehold } from './test/render';

const nb = (s: string | null | undefined) => (s ?? '').replace(/[\u00a0\u202f]/g, ' ');

async function seed() {
  const { services } = memoryServices({ 'USD/UAH': '40' });
  const { hid, card, food, groceries } = await seedHousehold(services);
  const tx = (
    type: 'expense' | 'income',
    amount: string,
    localDate: string,
    categoryId: string | null,
    merchant: string | null = null,
    isShared = true,
  ) =>
    services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type,
      amount,
      localDate,
      categoryId,
      merchant,
      isShared,
    });
  await tx('expense', '1000', '2026-10-03', groceries.id, 'Сільпо');
  await tx('expense', '1200', '2026-11-02', groceries.id, 'Сільпо');
  await tx('expense', '300', '2026-11-03', food.id, 'сільпо ');
  await tx('income', '30000', '2026-11-05', null);
  await tx('expense', '600', '2026-11-20', null, 'Кава', false);
  return { services, hid, card, food, groceries, tx };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('web: фаза 8 — аналітика', () => {
  it('сторінка «Аналітика»: підсумки, MoM, 5 графіків, продавці, наживо', async () => {
    const { services } = await seed();
    renderApp(services, '/analytics?m=2026-11');
    expect(await screen.findByText('Листопад 2026 р.')).toBeTruthy();
    const nav = screen.getByRole('link', { name: 'Аналітика' });
    expect(nav.className).toContain('active');
    const expense = await screen.findByText('Витрати', { selector: '.stat span' });
    const stat = expense.closest('.stat');
    expect(nb(stat?.textContent)).toMatch(/2 100.*▲ \+110%/);
    for (const id of [
      'chart-cashflow',
      'chart-structure',
      'chart-daily',
      'chart-networth',
      'chart-compare',
    ])
      expect(screen.getByTestId(id)).toBeTruthy();
    const cashflow = within(screen.getByTestId('chart-cashflow')).getAllByRole('row');
    expect(cashflow).toHaveLength(13); // заголовок + 12 місяців
    expect(nb(cashflow.at(-1)?.textContent)).toMatch(/Листопад 2026 р\..*30 000.*2 100.*\+27 900/);
    const daily = within(screen.getByTestId('chart-daily')).getAllByRole('row');
    expect(nb(daily[3]?.textContent)).toMatch(/3 листопада.*300.*1 500.*1 000/);
    const merchants = within(screen.getByTestId('merchants')).getAllByRole('row');
    expect(nb(merchants[0]?.textContent)).toMatch(/1сільпо2 раз\(и\)1 500/);
    const compare = within(screen.getByTestId('chart-compare')).getByRole('table', {
      name: 'Порівняння за категоріями',
    });
    expect(nb(compare.textContent)).toMatch(/Їжа.*1 500.*▲ \+50%/);
    expect(screen.getByTestId('live-status').textContent).toBe('● наживо');
  });

  it('перемикач валют: USD за курсом НБУ, без курсу — попередження', async () => {
    const user = userEvent.setup();
    const { services, hid } = await seed();
    await services.accounts.create({
      householdId: hid,
      name: 'Євро',
      type: 'cash',
      currency: 'EUR',
      openingBalance: '50',
    });
    renderApp(services, '/analytics?m=2026-11');
    const select = await screen.findByRole('combobox', { name: 'Валюта' });
    await waitFor(async () => {
      await user.click(select);
      const list = await screen.findByRole('listbox');
      expect(
        within(list)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['UAHбазова', 'USD', 'EUR']);
      await user.keyboard('{Escape}');
    });
    await choose(user, select, 'USD');
    await waitFor(() => {
      const stat = screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat');
      expect(nb(stat?.textContent)).toMatch(/\$52\.50|52,50/);
    });
    expect(screen.getByText(/Суми перераховано в USD/)).toBeTruthy();
    await choose(user, select, 'EUR');
    expect(nb((await screen.findByRole('alert')).textContent)).toContain(
      'Операцій без курсу до EUR: 5',
    );
  });

  it('фільтри: видимість і учасник', async () => {
    const user = userEvent.setup();
    const { services } = await seed();
    renderApp(services, '/analytics?m=2026-11');
    await screen.findByTestId('chart-cashflow');
    await user.click(screen.getByRole('button', { name: /^Фільтри/ }));
    await choose(user, screen.getByLabelText('Видимість'), 'personal');
    await waitFor(() => {
      const stat = screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat');
      expect(nb(stat?.textContent)).toMatch(/^Витрати600/);
    });
    await choose(user, screen.getByLabelText('Видимість'), '');
    await choose(user, screen.getByLabelText('Учасник'), 'Макс');
    await waitFor(() => {
      const stat = screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat');
      expect(nb(stat?.textContent)).toMatch(/^Витрати2 100/);
    });
  });

  it('дві зміни фільтрів поспіль не перетирають одна одну', async () => {
    const user = userEvent.setup();
    const { services, groceries } = await seed();
    renderApp(services, '/analytics?m=2026-11');
    await screen.findByTestId('chart-cashflow');
    await user.click(screen.getByRole('button', { name: /^Фільтри/ }));
    await choose(user, screen.getByLabelText('Категорія', { exact: true }), groceries.id);
    await choose(user, screen.getByLabelText('Видимість'), 'shared');
    await waitFor(() => {
      const stat = screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat');
      expect(nb(stat?.textContent)).toMatch(/^Витрати1 200/);
    });
  });

  it('експорт CSV і XLSX за обраний період', async () => {
    const user = userEvent.setup();
    const created: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      created.push(b as Blob);
      return 'blob:crab';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    const { services } = await seed();
    renderApp(services, '/analytics?m=2026-10');
    await screen.findByTestId('chart-cashflow');
    await user.click(screen.getByRole('button', { name: 'CSV' }));
    expect(nb((await screen.findByText(/Збережено crab-дім-2026-10\.csv/)).textContent)).toContain(
      'рядків: 1',
    );
    expect(click).toHaveBeenCalledTimes(1);
    const csv = await created[0]?.text();
    expect(csv).toContain('03.10.2026;Витрата;-1000,00;UAH');
    await user.click(screen.getByRole('button', { name: 'XLSX' }));
    expect(await screen.findByText(/Збережено crab-дім-2026-10\.xlsx/)).toBeTruthy();
    expect(created[1]?.type).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });

  it('Realtime: зміна з бота/іншого учасника оновлює аналітику без перезавантаження', async () => {
    const live = createMemoryLiveUpdates();
    const { services, tx, groceries } = await seed();
    renderApp(services, '/analytics?m=2026-11', live);
    await waitFor(() => {
      const stat = screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat');
      expect(nb(stat?.textContent)).toMatch(/^Витрати2 100/);
    });
    expect(live.subscribers).toBe(1);
    await tx('expense', '900', '2026-11-21', groceries.id, 'АТБ');
    act(() => {
      live.emit('other-household', 'transactions');
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(
      nb(screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat')?.textContent),
    ).toMatch(/^Витрати2 100/);
    const hid = (await services.households.list())[0]?.id ?? '';
    act(() => {
      live.emit(hid, 'transactions');
    });
    await waitFor(() => {
      const stat = screen.getByText('Витрати', { selector: '.stat span' }).closest('.stat');
      expect(nb(stat?.textContent)).toMatch(/^Витрати3 000/);
    });
  });
});
