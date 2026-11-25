import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { memoryServices, renderApp, seedHousehold } from './test/render';

describe('підтвердження видалення через пошту', () => {
  it('видалення простору просить код з листа і виконується лише після нього', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    await seedHousehold(services, 'Сімʼя');
    renderApp(services, '/settings');

    await user.click(await screen.findByRole('button', { name: 'Видалити домогосподарство' }));
    const dialog = await screen.findByRole('dialog', { name: 'Видалення простору' });
    expect(within(dialog).getByText(/Ми надіслали код|Код надіслано/)).toBeTruthy();
    expect(repo.confirmMailbox).toHaveLength(1);
    const code = repo.confirmMailbox[0]?.code;
    if (!code) throw new Error('expected mailbox code');

    await user.type(within(dialog).getByLabelText('Код із листа'), '000000');
    await user.click(within(dialog).getByRole('button', { name: 'Підтвердити видалення' }));
    expect(await within(dialog).findByText(/Невірний код/)).toBeTruthy();
    expect(
      (await services.households.list()).some((h) => h.name === 'Сімʼя' && h.deletedAt === null),
    ).toBe(true);

    await user.clear(within(dialog).getByLabelText('Код із листа'));
    await user.type(within(dialog).getByLabelText('Код із листа'), code);
    await user.click(within(dialog).getByRole('button', { name: 'Підтвердити видалення' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Видалення простору' })).toBeNull();
    });
    expect(
      (await services.households.list()).find((h) => h.name === 'Сімʼя')?.deletedAt,
    ).not.toBeNull();
  });

  it('архів порожнього рахунку не вимагає коду', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Порожній',
      type: 'cash',
      currency: 'UAH',
    });
    renderApp(services, '/accounts');
    const row = await screen.findByText('Порожній');
    const tr = row.closest('tr');
    if (!tr) throw new Error('row');
    await user.click(within(tr).getByRole('button', { name: 'В архів' }));
    await waitFor(() => {
      expect(screen.queryByText('Порожній')).toBeNull();
    });
    expect(repo.confirmMailbox).toHaveLength(0);
  });
});
