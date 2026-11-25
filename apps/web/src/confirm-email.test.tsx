import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { memoryServices, renderApp, seedHousehold } from './test/render';

describe('підтвердження видалення через пошту', () => {
  it('видалення бюджету просить код з листа і виконується лише після нього', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    await seedHousehold(services, 'Сімʼя');
    renderApp(services, '/settings');

    await user.click(await screen.findByRole('button', { name: 'Видалити бюджет' }));
    const dialog = await screen.findByRole('dialog', { name: 'Видалення бюджету' });
    expect(within(dialog).getByText(/Ми надіслали код|Код надіслано/)).toBeTruthy();
    expect(repo.confirmMailbox).toHaveLength(1);
    const code = repo.confirmMailbox[0]?.code;
    if (!code) throw new Error('expected mailbox code');

    // Сегментоване поле: група з 6 клітинок, фокус на першій, автосабміт після шостої цифри.
    const group = within(dialog).getByRole('group', { name: 'Код із листа' });
    const cells = within(group).getAllByRole('textbox');
    expect(cells).toHaveLength(6);
    await waitFor(() => {
      expect(document.activeElement).toBe(cells[0]);
    });
    await user.keyboard('000000');
    expect(await within(dialog).findByText(/Невірний код/)).toBeTruthy();
    expect(
      within(within(dialog).getByRole('group', { name: 'Код із листа' }))
        .getAllByRole('textbox')[0]
        ?.getAttribute('aria-invalid'),
    ).toBe('true');
    expect(
      (await services.households.list()).some((h) => h.name === 'Сімʼя' && h.deletedAt === null),
    ).toBe(true);

    // Після помилки клітинки очищено, фокус знову на першій.
    const fresh = within(within(dialog).getByRole('group', { name: 'Код із листа' })).getAllByRole(
      'textbox',
    );
    expect(fresh.map((c) => (c as HTMLInputElement).value).join('')).toBe('');
    await waitFor(() => {
      expect(document.activeElement).toBe(fresh[0]);
    });
    await user.keyboard(code);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Видалення бюджету' })).toBeNull();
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

  it('без пошти видалення бюджету вимагає введення точної назви', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    repo.setDestructiveEmailDelivery(false);
    await seedHousehold(services, 'Сімʼя');
    renderApp(services, '/settings');

    await user.click(await screen.findByRole('button', { name: 'Видалити бюджет' }));
    const dialog = await screen.findByRole('dialog', { name: 'Видалення бюджету' });
    expect(within(dialog).getByText('Сімʼя', { selector: 'code.confirm-phrase' })).toBeTruthy();
    expect(within(dialog).getByText(/разом із рахунками/)).toBeTruthy();
    const submit = within(dialog).getByRole('button', { name: 'Підтвердити видалення' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(repo.confirmMailbox).toHaveLength(0);

    const field = within(dialog).getByLabelText('Назва для підтвердження');
    await user.type(field, 'сімʼя');
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.clear(field);
    await user.type(field, 'Сімʼя');
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    await user.click(submit);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Видалення бюджету' })).toBeNull();
    });
    expect(
      (await services.households.list()).find((h) => h.name === 'Сімʼя')?.deletedAt,
    ).not.toBeNull();
    expect(repo.confirmMailbox).toHaveLength(0);
  });
});
