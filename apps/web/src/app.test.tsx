import { money } from '@crab/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { en } from './i18n/en';
import { translate } from './i18n';
import { uk } from './i18n/uk';
import { extractInviteToken } from './pages/OnboardingPage';
import { choose, memoryServices, renderApp, seedHousehold } from './test/render';

describe('web: операції', () => {
  it('додає витрату через форму, показує зведення і скасовує дію з тоасту', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { groceries } = await seedHousehold(services);
    renderApp(services);

    await screen.findByText('Листопад 2026 р.');
    await user.click(screen.getByRole('button', { name: 'Нова операція' }));
    const form = await screen.findByRole('form', { name: 'Нова операція' });
    await user.type(within(form).getByLabelText('Сума'), '65,50');
    await choose(user, within(form).getByLabelText('Категорія'), groceries.id);
    await user.type(within(form).getByLabelText('Де / кому'), 'Сільпо');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));

    expect(await screen.findByText('Сільпо')).toBeTruthy();
    expect(repo.transactions[0]?.amount).toEqual(money(6550n, 'UAH'));
    const summary = screen.getByLabelText('summary');
    await waitFor(() => {
      expect(
        within(summary)
          .getByText('Витрати')
          .nextElementSibling?.textContent.replace(/\u00A0/g, ' '),
      ).toBe('65,50 грн');
    });
    expect(screen.getByText('Операцію додано')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    await screen.findByText('Дію скасовано');
    await waitFor(() => {
      expect(screen.queryByText('Сільпо')).toBeNull();
    });
  });

  it('показує помилку валідації суми від сервісу ядра', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    await seedHousehold(services);
    renderApp(services);
    await user.click(await screen.findByRole('button', { name: 'Нова операція' }));
    const form = await screen.findByRole('form', { name: 'Нова операція' });
    await user.type(within(form).getByLabelText('Сума'), '1,250');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(await within(form).findByText('Неоднозначна сума: напишіть 1250 або 1,25')).toBeTruthy();
  });

  it('видалення з тоастом «Скасувати» відновлює операцію', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid, card } = await seedHousehold(services);
    await services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '10',
      merchant: 'Кава',
    });
    renderApp(services);
    await screen.findByText('Кава');
    await user.click(screen.getByRole('button', { name: 'Видалити' }));
    await waitFor(() => {
      expect(screen.queryByText('Кава')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(await screen.findByText('Кава')).toBeTruthy();
  });
});

describe('web: household', () => {
  it('без household — онбординг; створення веде на операції', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    renderApp(services);
    await user.type(await screen.findByLabelText('Назва бюджету'), 'Сімʼя');
    await user.type(screen.getByLabelText(/^Ваше імʼя в бюджеті/), 'Макс');
    await user.click(screen.getByRole('button', { name: 'Створити' }));
    expect(await screen.findByTestId('space-switcher')).toBeTruthy();
    expect(screen.getByTestId('space-switcher').textContent).toContain('Сімʼя');
    expect(screen.getByRole('link', { name: 'Операції' })).toBeTruthy();
  });

  it('перемикач household змінює дані на екрані', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const a = await seedHousehold(services, 'Квартира');
    await services.transactions.create({
      householdId: a.hid,
      accountId: a.card.id,
      type: 'expense',
      amount: '5',
      merchant: 'Оренда',
    });
    const b = await seedHousehold(services, 'Дача');
    await services.transactions.create({
      householdId: b.hid,
      accountId: b.card.id,
      type: 'expense',
      amount: '7',
      merchant: 'Насіння',
    });
    renderApp(services);
    expect(await screen.findByText('Насіння')).toBeTruthy();
    await user.click(screen.getByTestId('space-switcher'));
    await user.click(await screen.findByRole('menuitemradio', { name: /Квартира/ }));
    expect(await screen.findByText('Оренда')).toBeTruthy();
    expect(screen.queryByText('Насіння')).toBeNull();
  });

  it('рахунки показують баланс з урахуванням операцій', async () => {
    const { services } = memoryServices();
    const { hid, card } = await seedHousehold(services);
    await services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '250',
    });
    renderApp(services, '/accounts');
    const [nameCell] = await screen.findAllByRole('cell', { name: 'Картка' });
    expect(nameCell?.closest('tr')?.textContent.replace(/\u00A0/g, ' ')).toContain('750 грн');
  });
});

describe('i18n', () => {
  it('en покриває всі ключі uk, підстановка параметрів', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(uk).sort());
    expect(translate('en', 'accounts.total', { currency: 'UAH' })).toBe('Total in UAH');
  });
  it('токен інвайту з посилання або коду', () => {
    expect(extractInviteToken('http://127.0.0.1:5173/invite/abc123')).toBe('abc123');
    expect(extractInviteToken(' abc123 ')).toBe('abc123');
  });
});
