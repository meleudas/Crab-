import { money } from '@crab/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { choose, memoryServices, renderApp, seedHousehold } from './test/render';

const text = (el: Element | null | undefined) => el?.textContent.replace(/\u00A0/g, ' ') ?? '';

describe('web: рахунки в гривні', () => {
  it('загальний баланс у гривні з валютним рахунком за курсом НБУ', async () => {
    const { services } = memoryServices({ 'USD/UAH': '41.5' });
    const { hid } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Долари',
      type: 'cash',
      currency: 'USD',
      openingBalance: '100',
    });
    renderApp(services, '/accounts');
    const total = await screen.findByLabelText('Разом у UAH');
    await waitFor(() => {
      expect(text(within(total).getByRole('strong'))).toBe('5 150 грн');
    });
    expect(within(total).getByText('валютні рахунки — за курсом НБУ')).toBeTruthy();
    expect(text(screen.getByText(/≈ 4 150 грн/))).toContain('≈ 4 150 грн');
    expect(screen.getByText('НБУ 41,5 на 24 лист.')).toBeTruthy();
  });

  it('рахунок без курсу позначено, total лише з оцінених', async () => {
    const { services } = memoryServices();
    const { hid } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Євро',
      type: 'cash',
      currency: 'EUR',
    });
    renderApp(services, '/accounts');
    expect(await screen.findByText('немає курсу')).toBeTruthy();
    expect(screen.getByText('без курсу, не враховано рахунків: 1')).toBeTruthy();
  });

  it('переказ із рахунку: форма, тоаст, баланси', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid, card } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Подушка',
      type: 'savings',
      currency: 'UAH',
    });
    renderApp(services, '/accounts');
    const row = (await screen.findByText('Подушка')).closest('tr');
    if (!row) throw new Error('no row');
    const cardRow = screen
      .getAllByText('Картка')
      .find((el) => el.tagName === 'TD')
      ?.closest('tr');
    if (!cardRow) throw new Error('no card row');
    await user.click(within(cardRow).getByRole('button', { name: 'Переказ' }));
    const form = await screen.findByRole('form', { name: 'Новий переказ' });
    expect(within(form).getByLabelText('З рахунку').textContent).toContain(card.name);
    await user.type(within(form).getByLabelText('Сума списання, UAH'), '250');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Переказ додано')).toBeTruthy();
    expect(repo.transfers[0]?.toAmount).toEqual(money(25000n, 'UAH'));
    await waitFor(() => {
      expect(text(row.querySelector('td.num'))).toBe('250 грн');
    });
  });
});

describe('web: перекази', () => {
  it('між валютами: сума зарахування, список, видалення і undo', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Долари',
      type: 'cash',
      currency: 'USD',
    });
    renderApp(services, '/transfers');
    expect(await screen.findByText('Цього місяця переказів не було.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '+ Переказ' }));
    const form = await screen.findByRole('form', { name: 'Новий переказ' });
    await user.type(within(form).getByLabelText('Сума списання, UAH'), '415');
    await user.type(within(form).getByLabelText('Зараховано, USD'), '10');
    expect(within(form).getByText(/візьмемо курс НБУ/)).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));

    expect(await screen.findByText('Картка → Долари')).toBeTruthy();
    expect(repo.transfers[0]?.toAmount).toEqual(money(1000n, 'USD'));
    expect(text(screen.getByText(/→ 10 \$/))).toContain('10 $');

    await user.click(screen.getByRole('button', { name: 'Видалити' }));
    expect(await screen.findByText('Переказ видалено')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('Картка → Долари')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(await screen.findByText('Картка → Долари')).toBeTruthy();
  });

  it('помилки: той самий рахунок і обидва поля валютної частини', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid, card } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Долари',
      type: 'cash',
      currency: 'USD',
    });
    renderApp(services, '/transfers');
    await user.click(await screen.findByRole('button', { name: '+ Переказ' }));
    const form = await screen.findByRole('form', { name: 'Новий переказ' });
    await user.type(within(form).getByLabelText('Сума списання, UAH'), '100');
    await user.type(within(form).getByLabelText('Зараховано, USD'), '2');
    await user.type(within(form).getByLabelText('Курс: UAH за 1 USD'), '41,5');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(
      await within(form).findByText('Вкажіть або суму зарахування, або курс — не обидва'),
    ).toBeTruthy();
    await choose(user, within(form).getByLabelText('На рахунок'), card.id);
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(await within(form).findByText('Оберіть різні рахунки')).toBeTruthy();
  });
});

describe('web: курс у формі переказу', () => {
  it('курс вводиться як «грн за 1 $» і перераховується для ядра', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    const { hid } = await seedHousehold(services);
    await services.accounts.create({
      householdId: hid,
      name: 'Долари',
      type: 'cash',
      currency: 'USD',
    });
    renderApp(services, '/transfers');
    await user.click(await screen.findByRole('button', { name: '+ Переказ' }));
    const form = await screen.findByRole('form', { name: 'Новий переказ' });
    await user.type(within(form).getByLabelText('Сума списання, UAH'), '4150');
    await user.type(within(form).getByLabelText('Курс: UAH за 1 USD'), '41,5');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Картка → Долари')).toBeTruthy();
    expect(repo.transfers[0]?.toAmount).toEqual(money(10000n, 'USD'));
    expect(repo.transfers[0]?.fxRate).toBe('0.0240963855');
    expect(screen.getByText(/курс: 1 USD = 41,5 UAH/)).toBeTruthy();
  });
});

describe('web: бюджети', () => {
  it('загальний і категорійний ліміт на місяць; статуси й залишок', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid, card, groceries, food } = await seedHousehold(services);
    await services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '900',
      categoryId: groceries.id,
    });
    renderApp(services, '/budgets');
    expect(
      await screen.findByText('Лімітів ще немає — задайте перший ліміт у формі.'),
    ).toBeTruthy();
    const form = screen.getByRole('form', { name: /^Ліміт на листопад 2026/ });
    await user.type(within(form).getByLabelText('Ліміт, UAH'), '5000');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    const total = await screen.findByRole('progressbar', { name: 'Загальний (усі витрати)' });
    expect(total.getAttribute('aria-valuenow')).toBe('18');

    await choose(user, within(form).getByLabelText('Ліміт для'), food.id);
    await user.type(within(form).getByLabelText('Ліміт, UAH'), '1000');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    const bar = await screen.findByRole('progressbar', { name: '🍽 Їжа' });
    const line = bar.closest('li');
    expect(within(line as HTMLElement).getByText(/близько до ліміту/)).toBeTruthy();
    expect(text(within(line as HTMLElement).getByText(/лишилось/))).toBe('лишилось 100 грн');

    // редагування: підставляє ліміт у форму, повторне збереження оновлює
    await user.click(within(line as HTMLElement).getByRole('button', { name: 'Редагувати' }));
    const input = within(form).getByLabelText('Ліміт, UAH');
    expect((input as HTMLInputElement).value).toBe('1000');
    await user.clear(input);
    await user.type(input, '800');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText(/перевищено на 100/)).toBeTruthy();

    await user.click(within(line as HTMLElement).getByRole('button', { name: 'В архів' }));
    await waitFor(() => {
      expect(screen.queryByRole('progressbar', { name: '🍽 Їжа' })).toBeNull();
    });
  });

  it('валідація ліміту', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    await seedHousehold(services);
    renderApp(services, '/budgets');
    const form = await screen.findByRole('form', { name: /^Ліміт на листопад 2026/ });
    await user.type(within(form).getByLabelText('Ліміт, UAH'), '0');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(await within(form).findByText('Сума має бути більшою за нуль')).toBeTruthy();
  });
});

describe('web: бюджети по місяцях (фаза 4)', () => {
  it('наступний місяць успадковує ліміт; новий ліміт діє з місяця, минулий не змінюється; історія', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    await seedHousehold(services);
    renderApp(services, '/budgets');
    const nov = await screen.findByRole('form', { name: /^Ліміт на листопад 2026/ });
    await user.type(within(nov).getByLabelText('Ліміт, UAH'), '5000');
    await user.click(within(nov).getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('ліміт задано на цей місяць')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Наступний місяць' }));
    const dec = await screen.findByRole('form', { name: /^Ліміт на грудень 2026/ });
    expect(await screen.findByText(/ліміт діє з місяця: Листопад 2026/)).toBeTruthy();
    const line = screen.getByRole('progressbar', { name: 'Загальний (усі витрати)' }).closest('li');
    await user.click(within(line as HTMLElement).getByRole('button', { name: 'Редагувати' }));
    const input = within(dec).getByLabelText('Ліміт, UAH');
    await user.clear(input);
    await user.type(input, '7000');
    await user.click(within(dec).getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('ліміт задано на цей місяць')).toBeTruthy();
    const history = await screen.findByLabelText('Історія лімітів');
    await waitFor(() => {
      expect(
        within(history)
          .getAllByRole('listitem')
          .map((li) => text(li)),
      ).toEqual(['Грудень 2026 р. і далі7 000 грн', 'Листопад 2026 р. і далі5 000 грн']);
    });

    await user.click(screen.getByRole('button', { name: 'Попередній місяць' }));
    await screen.findByRole('form', { name: /^Ліміт на листопад 2026/ });
    await waitFor(() => {
      expect(
        text(
          screen
            .getByRole('progressbar', { name: 'Загальний (усі витрати)' })
            .closest('li')
            ?.querySelector('.breakdown-head span'),
        ),
      ).toBe('0 грн / 5 000 грн');
    });
  });

  it('учасник (не власник) теж керує бюджетами', async () => {
    const user = userEvent.setup();
    const { services, repo } = memoryServices();
    await seedHousehold(services);
    const h = repo.households[0];
    if (h) repo.households[0] = { ...h, role: 'member' };
    renderApp(services, '/budgets');
    const form = await screen.findByRole('form', { name: /^Ліміт на листопад 2026/ });
    await user.type(within(form).getByLabelText('Ліміт, UAH'), '300');
    await user.click(within(form).getByRole('button', { name: 'Зберегти' }));
    expect(
      await screen.findByRole('progressbar', { name: 'Загальний (усі витрати)' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'В архів' })).toBeTruthy();
  });
});

describe('web: Telegram у налаштуваннях', () => {
  it('без username бота — підказка; рахунок бота за замовчуванням зберігається', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    const { hid, card } = await seedHousehold(services);
    renderApp(services, '/settings');
    const section = await screen.findByRole('region', { name: 'Telegram-бот' });
    expect(
      within(section).getByText(
        'Telegram не привʼязано. Привʼяжіть, щоб записувати витрати з телефона.',
      ),
    ).toBeTruthy();
    const select = within(section).getByLabelText<HTMLButtonElement>(
      'Рахунок бота за замовчуванням',
    );
    await waitFor(() => {
      expect(select.disabled).toBe(false);
    });
    await choose(user, select, card.id);
    await waitFor(async () => {
      expect((await services.households.settings(hid)).defaultAccountId).toBe(card.id);
    });
  });
});

describe('web: привʼязка Telegram', () => {
  it('посилання t.me/<bot>?start=<token>, статус привʼязки і відвʼязка', async () => {
    vi.stubEnv('VITE_TELEGRAM_BOT_USERNAME', 'crab_family_bot');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      const user = userEvent.setup();
      const { services, repo } = memoryServices();
      await seedHousehold(services);
      const view = renderApp(services, '/settings');
      const section = await screen.findByRole('region', { name: 'Telegram-бот' });
      await user.click(within(section).getByRole('button', { name: 'Привʼязати Telegram' }));
      const open = await within(section).findByRole('link', { name: 'Відкрити в Telegram' });
      const href = open.getAttribute('href') ?? '';
      expect(href).toMatch(/^https:\/\/t\.me\/crab_family_bot\?start=\w+$/);
      expect(within(section).getByText(/діє 10 хвилин/)).toBeTruthy();
      // бот спожив токен → після перезавантаження сторінки видно привʼязку
      repo.linkTelegram(href.split('start=')[1] ?? '', 'maksym');
      view.unmount();
      renderApp(services, '/settings');
      const again = await screen.findByRole('region', { name: 'Telegram-бот' });
      expect(await within(again).findByText(/Привʼязано: @maksym/)).toBeTruthy();
      await user.click(within(again).getByRole('button', { name: 'Відвʼязати' }));
      expect(await within(again).findByText(/Telegram не привʼязано/)).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });
});

describe('web: порівняння з попереднім місяцем', () => {
  it('картки зведення і категорії показують зміну', async () => {
    const { services } = memoryServices();
    const { hid, card, groceries } = await seedHousehold(services);
    await services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '200',
      categoryId: groceries.id,
      localDate: '2026-10-10',
    });
    await services.transactions.create({
      householdId: hid,
      accountId: card.id,
      type: 'expense',
      amount: '300',
      categoryId: groceries.id,
    });
    renderApp(services);
    const summary = await screen.findByLabelText('summary');
    const cardOf = (label: string) => {
      const el = within(summary).getByText(label).parentElement;
      if (!el) throw new Error(label);
      return el;
    };
    const expenseCard = () => cardOf('Витрати');
    await waitFor(() => {
      expect(text(within(expenseCard()).getByText(/до попереднього місяця/))).toBe(
        '▲ +50% до попереднього місяця',
      );
    });
    const delta = within(expenseCard()).getByText(/до попереднього місяця/);
    expect(delta.className).toContain('bad');
    expect(delta.getAttribute('title')?.replace(/\u00A0/g, ' ')).toBe('Попередній місяць: 200 грн');
    const incomeCard = cardOf('Доходи');
    expect(within(incomeCard).getByText('як у попередньому місяці')).toBeTruthy();
    // у розбивці за категоріями — компактна зміна без підпису
    expect(screen.getAllByText('▲ +50%').length).toBeGreaterThan(0);
  });
});
