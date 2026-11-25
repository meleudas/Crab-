import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  type BankClient,
  type BankConnectionView,
  type BankDuplicateAction,
  type BankMapping,
  BankError,
} from './lib/bank';
import { choose, memoryServices, renderApp, seedHousehold } from './test/render';

const TOKEN = 'uFakeTokenForWebTest_0123456789abcdefghij';

function fakeBank() {
  const calls: {
    connect: string[];
    configure: { mappings: readonly BankMapping[]; months: number }[];
    resolved: [string, BankDuplicateAction][];
    disconnected: string[];
  } = { connect: [], configure: [], resolved: [], disconnected: [] };
  let connections: BankConnectionView[] = [];
  let dups = [
    {
      itemId: 'item-1',
      occurredAt: '2026-11-23T10:00:00Z',
      amountMinor: -12550,
      currency: 'UAH',
      description: 'Aroma Kava',
      other: { merchant: 'Кава', note: null, localDate: '2026-11-23', source: 'manual' },
    },
  ];
  const client: BankClient = {
    list: () => Promise.resolve(connections),
    duplicates: () => Promise.resolve(connections.length ? dups : []),
    connect(_hid, token) {
      calls.connect.push(token);
      if (token !== TOKEN) return Promise.reject(new BankError('bank_token_invalid', 400));
      connections = [
        {
          id: 'conn-1',
          userId: 'user-1',
          clientName: 'Іван Тест',
          status: 'pending',
          webhookStatus: 'none',
          lastEventAt: null,
          connectedAt: null,
          jobs: [],
          accounts: [
            {
              id: 'ba-black',
              externalId: 'black',
              kind: 'card',
              title: 'Моно · Чорна картка ·1111',
              currency: 'UAH',
              currencyNumeric: 980,
              maskedPan: '537541******1111',
              balanceMinor: 1_250_000,
              accountId: null,
              importEnabled: false,
              isShared: true,
            },
            {
              id: 'ba-gbp',
              externalId: 'gbp',
              kind: 'card',
              title: 'Моно · Чорна картка GBP',
              currency: null,
              currencyNumeric: 826,
              maskedPan: null,
              balanceMinor: 100,
              accountId: null,
              importEnabled: false,
              isShared: true,
            },
            {
              id: 'ba-jar',
              externalId: 'jar',
              kind: 'jar',
              title: 'Банка «Відпустка»',
              currency: 'UAH',
              currencyNumeric: 980,
              maskedPan: null,
              balanceMinor: 500_000,
              accountId: null,
              importEnabled: false,
              isShared: true,
            },
          ],
        },
      ];
      return Promise.resolve({ connectionId: 'conn-1' });
    },
    configure(_id, mappings, months) {
      calls.configure.push({ mappings, months });
      const c = connections[0];
      if (!c) return Promise.reject(new Error('no connection'));
      connections = [
        {
          ...c,
          status: 'active',
          webhookStatus: 'active',
          accounts: c.accounts.map((a) => {
            const m = mappings.find((x) => x.bank_account_id === a.id);
            return m?.mode === 'link'
              ? { ...a, accountId: m.account_id ?? null, importEnabled: true }
              : a;
          }),
          jobs: [
            {
              id: 'job-1',
              bankAccountId: 'ba-black',
              fromAt: '2026-10-24T00:00:00Z',
              toAt: '2026-11-24T00:00:00Z',
              cursorAt: '2026-11-08T12:00:00Z',
              status: 'queued',
              imported: 12,
              error: null,
            },
          ],
        },
      ];
      return Promise.resolve({ enabled: 1, jobs: 1, webhook: 'active' as const });
    },
    disconnect(id) {
      calls.disconnected.push(id);
      connections = [];
      return Promise.resolve();
    },
    resolveDuplicate(id, action) {
      calls.resolved.push([id, action]);
      dups = dups.filter((d) => d.itemId !== id);
      return Promise.resolve();
    },
  };
  return { client, calls };
}

describe('монобанк на сторінці рахунків', () => {
  it('токен → привʼязка карток → прогрес імпорту → дублі → відключення', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { card } = await seedHousehold(services);
    const bank = fakeBank();
    renderApp(services, '/accounts', undefined, null, bank.client);

    const section = await screen.findByRole('region', { name: 'Монобанк' });
    expect(
      within(section).getByRole('link', { name: 'Відкрити api.monobank.ua' }).getAttribute('href'),
    ).toBe('https://api.monobank.ua/');
    const input = within(section).getByLabelText(/Персональний токен/);
    expect(input.getAttribute('type')).toBe('password');

    // неправильний токен → зрозуміла помилка
    await user.type(input, 'wrongTokenLooksValid_000000000000');
    await user.click(within(section).getByRole('button', { name: 'Підключити' }));
    expect(await within(section).findByText(/Монобанк не прийняв токен/)).toBeTruthy();

    await user.clear(input);
    await user.type(input, TOKEN);
    await user.click(within(section).getByRole('button', { name: 'Підключити' }));
    expect(bank.calls.connect.at(-1)).toBe(TOKEN);

    // налаштування: чорна → існуюча «Картка», GBP не підтримується, банка → новий рахунок
    expect(await within(section).findByText('Що імпортувати')).toBeTruthy();
    expect(within(section).getByText('Валюта GBP поки не підтримується')).toBeTruthy();
    expect(screen.queryByDisplayValue(TOKEN)).toBeNull();
    await choose(
      user,
      within(section).getByRole('combobox', { name: 'Моно · Чорна картка ·1111' }),
      card.id,
    );
    await choose(user, within(section).getByRole('combobox', { name: 'Історія операцій' }), '1');
    await user.click(within(section).getByRole('button', { name: 'Зберегти й почати імпорт' }));

    await waitFor(() => {
      expect(bank.calls.configure).toHaveLength(1);
    });
    expect(bank.calls.configure[0]).toEqual({
      months: 1,
      mappings: [
        { bank_account_id: 'ba-black', mode: 'link', account_id: card.id },
        { bank_account_id: 'ba-gbp', mode: 'skip' },
        { bank_account_id: 'ba-jar', mode: 'create', name: 'Банка «Відпустка»' },
      ],
    });

    expect(await within(section).findByText('Підключено: Іван Тест')).toBeTruthy();
    expect(within(section).getByText('Нові операції приходять одразу')).toBeTruthy();
    expect(within(section).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
    expect(within(section).getByText(/Імпорт історії: 50%/)).toBeTruthy();

    // можливий дубль
    expect(await within(section).findByText('Можливі дублі (1)')).toBeTruthy();
    await user.click(within(section).getByRole('button', { name: 'Залишити обидві' }));
    await waitFor(() => {
      expect(bank.calls.resolved).toEqual([['item-1', 'keep']]);
    });

    // відключення з підтвердженням
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await user.click(within(section).getByRole('button', { name: 'Відключити' }));
    confirmSpy.mockRestore();
    await waitFor(() => {
      expect(bank.calls.disconnected).toEqual(['conn-1']);
    });
    expect(await within(section).findByRole('button', { name: 'Підключити' })).toBeTruthy();
  });
});
