import { describe, expect, it } from 'vitest';
import type { Account, Category } from '../app/model.js';
import { money } from '../money/money.js';
import type { LocalDate } from '../time/local-date.js';
import { latinKey, matchAccount } from './match.js';
import { type EntryContext, parseAmountText, parseEntryText } from './parse-entry.js';

function account(
  id: string,
  name: string,
  type: Account['type'],
  currency: 'UAH' | 'USD' = 'UAH',
): Account {
  return {
    id,
    householdId: 'h',
    name,
    type,
    currency,
    openingBalance: money(0n, currency),
    isActive: true,
    sortOrder: 0,
    archived: false,
  };
}
function category(
  id: string,
  name: string,
  kind: Category['kind'] = 'expense',
  parentId: string | null = null,
): Category {
  return {
    id,
    householdId: 'h',
    parentId,
    kind,
    name,
    icon: null,
    isSystem: true,
    sortOrder: 0,
    archived: false,
  };
}

const ctx: EntryContext = {
  today: '2026-11-24' as LocalDate,
  accounts: [
    account('mono', 'Monobank', 'card'),
    account('cash', 'Гаманець', 'cash'),
    account('save', 'Подушка', 'savings'),
    account('usd', 'Долари', 'cash', 'USD'),
  ],
  categories: [
    category('food', 'Їжа'),
    category('groc', 'Продукти', 'expense', 'food'),
    category('cafe', 'Кафе й ресторани', 'expense', 'food'),
    category('taxi', 'Таксі', 'expense', 'transport'),
    category('salary', 'Зарплата', 'income'),
    category('other-inc', 'Інший дохід', 'income'),
  ],
};

describe('parseAmountText', () => {
  it.each([
    ['65', '65'],
    ['65,5', '65.5'],
    ['1 250,00', '1250'],
    ['1к', '1000'],
    ['1.5к', '1500'],
    ['1,5к', '1500'],
    ['2k', '2000'],
    ['2 тис', '2000'],
    ['0,99', '0.99'],
  ])('%s → %s', (input, value) => {
    expect(parseAmountText(input)).toEqual({ kind: 'exact', value });
  });

  it('«1,250» та «1.250» — неоднозначно, два варіанти', () => {
    expect(parseAmountText('1,250')).toEqual({
      kind: 'ambiguous',
      options: ['1250', '1.25'],
      input: '1,250',
    });
    expect(parseAmountText('1.250')).toEqual({
      kind: 'ambiguous',
      options: ['1250', '1.25'],
      input: '1.250',
    });
  });

  it('некоректне — null', () => {
    expect(parseAmountText('abc')).toBeNull();
    expect(parseAmountText('0')).toBeNull();
    expect(parseAmountText('1,2345к')).toBeNull();
  });
});

describe('parseEntryText: транзакції', () => {
  it('«кава 65» — витрата, категорія за словником, нотатка', () => {
    expect(parseEntryText('кава 65', ctx)).toMatchObject({
      kind: 'transaction',
      type: 'expense',
      amount: { kind: 'exact', value: '65' },
      categoryId: 'cafe',
      accountId: null,
      localDate: null,
      note: 'кава',
      currency: null,
    });
  });

  it('«таксі 240 грн вчора з моно» — дата, валюта, рахунок за транслітом', () => {
    expect(parseEntryText('таксі 240 грн вчора з моно', ctx)).toMatchObject({
      type: 'expense',
      amount: { kind: 'exact', value: '240' },
      currency: 'UAH',
      categoryId: 'taxi',
      accountId: 'mono',
      localDate: '2026-11-23',
      note: 'таксі',
    });
  });

  it('«зарплата +35к» — дохід, тисячі', () => {
    expect(parseEntryText('зарплата +35к', ctx)).toMatchObject({
      type: 'income',
      amount: { kind: 'exact', value: '35000' },
      categoryId: 'salary',
    });
  });

  it('«продукти 1 250,50 готівкою 21.11» — пробіл у тисячах, рахунок за типом, дата dd.mm', () => {
    expect(parseEntryText('продукти 1 250,50 готівкою 21.11', ctx)).toMatchObject({
      amount: { kind: 'exact', value: '1250.5' },
      categoryId: 'groc',
      accountId: 'cash',
      localDate: '2026-11-21',
      note: 'продукти',
    });
  });

  it('дата на початку та майбутній день — минулий рік', () => {
    expect(parseEntryText('25.12 подарунок 500', ctx)).toMatchObject({
      localDate: '2025-12-25',
      amount: { kind: 'exact', value: '500' },
      categoryId: null,
      note: 'подарунок',
    });
  });

  it('«$12.50 кава» — валюта префіксом', () => {
    expect(parseEntryText('$12.50 кава', ctx)).toMatchObject({
      amount: { kind: 'exact', value: '12.5' },
      currency: 'USD',
    });
  });

  it('«обід 1,250» — неоднозначна сума', () => {
    expect(parseEntryText('обід 1,250', ctx)).toMatchObject({
      amount: { kind: 'ambiguous', options: ['1250', '1.25'] },
      categoryId: 'cafe',
    });
  });

  it('«отримав 500 борг» без категорії — дохід', () => {
    expect(parseEntryText('отримав 500', ctx)).toMatchObject({
      type: 'income',
      categoryId: null,
      note: null,
    });
  });

  it('без суми — помилка', () => {
    expect(parseEntryText('просто текст', ctx)).toEqual({
      kind: 'error',
      reason: 'no_amount',
      raw: 'просто текст',
    });
    expect(parseEntryText('кава 1,2345', ctx)).toMatchObject({
      kind: 'error',
      reason: 'invalid_amount',
    });
  });
});

describe('parseEntryText: перекази', () => {
  it('«переказ 2000 моно → готівка»', () => {
    expect(parseEntryText('переказ 2000 моно → готівка', ctx)).toMatchObject({
      kind: 'transfer',
      amount: { kind: 'exact', value: '2000' },
      fromAccountId: 'mono',
      toAccountId: 'cash',
      note: null,
    });
  });

  it('стрілка без пробілів і «->»', () => {
    expect(parseEntryText('переказ 1к моно->подушка', ctx)).toMatchObject({
      amount: { kind: 'exact', value: '1000' },
      fromAccountId: 'mono',
      toAccountId: 'save',
    });
    expect(parseEntryText('500 гаманець→моно', ctx)).toMatchObject({
      kind: 'transfer',
      fromAccountId: 'cash',
      toAccountId: 'mono',
    });
  });

  it('сценарій 4: «перекинув 5000 з картки на накопичувальний»', () => {
    expect(parseEntryText('перекинув 5000 з картки на накопичувальний', ctx)).toMatchObject({
      kind: 'transfer',
      amount: { kind: 'exact', value: '5000' },
      fromAccountId: 'mono',
      toAccountId: 'save',
    });
  });

  it('«переказ 100 на подушку» — лише отримувач', () => {
    expect(parseEntryText('переказ 100 на подушку вчора', ctx)).toMatchObject({
      fromAccountId: null,
      toAccountId: 'save',
      localDate: '2026-11-23',
    });
  });
});

describe('match', () => {
  it('латинізація для порівняння', () => {
    expect(latinKey('Моно')).toBe('mono');
    expect(latinKey('Приват')).toBe(latinKey('Privat'));
  });
  it('рахунок за назвою, відмінками і типом', () => {
    expect(matchAccount('подушку', ctx.accounts)?.id).toBe('save');
    expect(matchAccount('monobank', ctx.accounts)?.id).toBe('mono');
    expect(matchAccount('кеш', ctx.accounts)?.id).toBe('cash');
    expect(matchAccount('кава', ctx.accounts)).toBeNull();
  });
});
