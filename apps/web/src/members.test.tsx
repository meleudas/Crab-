import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { memoryServices, renderApp, seedHousehold } from './test/render';

describe('учасники бюджету', () => {
  it('свій рядок позначено «ви», імʼя можна змінити', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid } = await seedHousehold(services, 'Сімʼя');
    renderApp(services, '/settings');

    const list = await screen.findByRole('list', { name: 'Учасники' });
    const row = await within(list).findByRole('listitem');
    expect(row.textContent).toMatch(/^Макс \(ви\)\s*власник/);

    const input = await screen.findByRole('textbox', { name: /Ваше імʼя/ });
    const save = screen.getByRole('button', { name: 'Змінити імʼя' });
    expect(save.hasAttribute('disabled')).toBe(true);
    await user.clear(input);
    await user.type(input, 'Демо-користувач');
    await user.click(save);

    await waitFor(() => {
      expect(within(list).getByRole('listitem').textContent).toMatch(/^Демо-користувач \(ви\)/);
    });
    expect((await services.households.members(hid)).map((m) => m.displayName)).toEqual([
      'Демо-користувач',
    ]);
  });
});
