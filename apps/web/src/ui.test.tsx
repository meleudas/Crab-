import { applyTerms, type LocalDate } from '@crab/core';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Select } from './components/ui/Select';
import { I18nProvider, pluralIndex } from './i18n';
import {
  activeFilterCount,
  dropUnknown,
  EMPTY_FILTERS,
  parseFilters,
  writeFilters,
} from './lib/filters';
import { periodBounds, presetPeriod } from './lib/period';
import { memoryServices, renderApp, seedHousehold } from './test/render';

describe('терміни й множина', () => {
  it('applyTerms підставляє «бюджет» і «ліміти», без «домогосподарства»', () => {
    expect(applyTerms('Перемкнути {@space}', 'uk')).toBe('Перемкнути бюджет');
    expect(applyTerms('{@Limits}', 'uk')).toBe('Ліміти');
    expect(applyTerms('{@product}', 'uk')).toBe('Crabs');
  });
  it('pluralIndex: один / кілька / багато', () => {
    expect([1, 2, 5, 11, 21, 22, 25].map((n) => pluralIndex('uk', n))).toEqual([
      0, 1, 2, 2, 0, 1, 2,
    ]);
    expect([1, 2].map((n) => pluralIndex('en', n))).toEqual([0, 2]);
  });
});

describe('фільтри в URL', () => {
  it('стабільний round-trip і зворотна сумісність зі старими ключами', () => {
    const f = {
      ...EMPTY_FILTERS,
      accounts: ['a2', 'a1'],
      categories: ['c1'],
      type: 'expense' as const,
      min: '100',
      q: 'кава',
      sort: '-amount' as const,
    };
    const params = writeFilters(new URLSearchParams('m=2026-11'), f);
    expect(params.get('m')).toBe('2026-11');
    expect(params.get('type')).toBe('expense');
    expect(parseFilters(params)).toEqual(f);
    expect(activeFilterCount(f)).toBeGreaterThanOrEqual(5);
    expect(parseFilters(new URLSearchParams('account=a1&category=c1')).accounts).toEqual(['a1']);
  });
  it('невідомі id відкидаються з лічильником', () => {
    const { filters, dropped } = dropUnknown(
      { ...EMPTY_FILTERS, accounts: ['a1', 'x'], categories: ['y'] },
      { accounts: new Set(['a1']), categories: new Set(['c1']) },
    );
    expect(dropped).toBe(2);
    expect(filters.accounts).toEqual(['a1']);
    expect(filters.categories).toEqual([]);
  });
});

describe('пресети періоду (межі [from, to))', () => {
  const today = '2026-11-25' as LocalDate;
  it('календарні місяці', () => {
    expect(periodBounds(presetPeriod('thisMonth', today, 1))).toEqual({
      from: '2026-11-01',
      to: '2026-12-01',
    });
    expect(periodBounds(presetPeriod('lastMonth', today, 1))).toEqual({
      from: '2026-10-01',
      to: '2026-11-01',
    });
    expect(periodBounds(presetPeriod('last3', today, 1))).toEqual({
      from: '2026-09-01',
      to: '2026-12-01',
    });
    expect(periodBounds(presetPeriod('thisYear', today, 1))).toEqual({
      from: '2026-01-01',
      to: '2027-01-01',
    });
  });
  it('місяць з 25-го числа', () => {
    expect(periodBounds(presetPeriod('thisMonth', today, 25))).toEqual({
      from: '2026-11-25',
      to: '2026-12-25',
    });
    expect(periodBounds(presetPeriod('lastMonth', today, 25))).toEqual({
      from: '2026-10-25',
      to: '2026-11-25',
    });
  });
});

describe('Select', () => {
  function Harness() {
    const [value, setValue] = useState('');
    return (
      <I18nProvider>
        <label htmlFor="s">Фрукт</label>
        <Select
          id="s"
          aria-label="Фрукт"
          value={value}
          onChange={setValue}
          clearable
          placeholder="Оберіть"
          options={[
            { value: 'a', label: 'Абрикос' },
            { value: 'b', label: 'Банан' },
            { value: 'c', label: 'Вишня' },
          ]}
        />
        <output>{value || '—'}</output>
      </I18nProvider>
    );
  }
  it('клавіатура: відкрити, стрілки, Enter; очищення', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByRole('combobox', { name: 'Фрукт' });
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    const list = await screen.findByRole('listbox');
    expect(within(list).getAllByRole('option')).toHaveLength(3);
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });
    expect(screen.getByText('b')).toBeTruthy();
    expect(trigger.textContent).toContain('Банан');
    await user.click(screen.getByRole('button', { name: 'Очистити' }));
    expect(trigger.textContent).toContain('Оберіть');
  });
});

describe('гарячі клавіші, палітра, дерево', () => {
  async function app(path = '/transactions?m=2026-11') {
    const { services } = memoryServices();
    const seeded = await seedHousehold(services);
    renderApp(services, path);
    await screen.findByRole('heading', { name: 'Операції' });
    return seeded;
  }

  it('G C відкриває категорії, ? — довідку, N — нову операцію', async () => {
    const user = userEvent.setup();
    await app();
    await user.keyboard('n');
    expect(await screen.findByRole('dialog', { name: 'Нова операція' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.keyboard('{Shift>}[Slash]{/Shift}');
    expect(await screen.findByRole('dialog', { name: 'Гарячі клавіші' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.keyboard('gc');
    expect(await screen.findByRole('heading', { name: 'Категорії' })).toBeTruthy();
  });

  it('гарячі клавіші не спрацьовують під час введення тексту', async () => {
    const user = userEvent.setup();
    await app();
    await user.click(screen.getByRole('button', { name: /^Фільтри/ }));
    const search = await screen.findByPlaceholderText(/Продавець/);
    await user.type(search, 'ngc');
    expect(screen.queryByRole('dialog', { name: 'Нова операція' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Операції' })).toBeTruthy();
  });

  it('Ctrl+K — палітра команд з переходами', async () => {
    const user = userEvent.setup();
    await app();
    await user.keyboard('{Control>}k{/Control}');
    const input = await screen.findByPlaceholderText('Куди перейти чи що зробити?');
    await user.type(input, 'Ліміти');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Ліміти' })).toBeTruthy();
  });

  it('недоступні id з посилання відкидаються з повідомленням', async () => {
    await app('/transactions?m=2026-11&acc=nope&cat=nope2');
    expect(
      (await screen.findByText(/Частину фільтрів із посилання пропущено/)).textContent,
    ).toContain('(2)');
  });

  it('дерево категорій: стрілки розгортають і переходять між вузлами', async () => {
    const user = userEvent.setup();
    await app();
    await user.keyboard('gc');
    const tree = await screen.findByRole('tree');
    const food = within(tree).getByRole('treeitem', { name: 'Їжа' });
    food.focus();
    await user.keyboard('{ArrowLeft}');
    expect(food.getAttribute('aria-expanded')).toBe('false');
    await user.keyboard('{ArrowRight}');
    expect(food.getAttribute('aria-expanded')).toBe('true');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Продукти');
  });

  it('перемикач бюджету: роль, учасники, перемикання', async () => {
    const user = userEvent.setup();
    const { services } = memoryServices();
    await seedHousehold(services, 'Квартира');
    await seedHousehold(services, 'Сімʼя');
    renderApp(services, '/transactions?m=2026-11');
    const trigger = await screen.findByTestId('space-switcher');
    await waitFor(() => {
      expect(trigger.textContent).toContain('1 учасник');
    });
    await user.click(trigger);
    const items = await screen.findAllByRole('menuitemradio');
    expect(items).toHaveLength(2);
    expect(screen.getByText('Створити новий бюджет')).toBeTruthy();
    expect(screen.getByText('Приєднатися за запрошенням')).toBeTruthy();
    const other = items.find((i) => i.getAttribute('aria-checked') === 'false');
    expect(other).toBeDefined();
    const name = other?.textContent.includes('Квартира') ? 'Квартира' : 'Сімʼя';
    if (other) await user.click(other);
    await waitFor(() => {
      expect(screen.getByTestId('space-switcher').textContent).toContain(name);
    });
  });

  it('чекліст можна сховати, і він не повертається', async () => {
    const user = userEvent.setup();
    await app();
    expect(await screen.findByRole('heading', { name: 'Початок роботи' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Сховати чекліст' }));
    expect(screen.queryByRole('heading', { name: 'Початок роботи' })).toBeNull();
    await user.keyboard('gc');
    await screen.findByRole('heading', { name: 'Категорії' });
    await user.keyboard('gt');
    await screen.findByRole('heading', { name: 'Операції' });
    expect(screen.queryByRole('heading', { name: 'Початок роботи' })).toBeNull();
  });
});
