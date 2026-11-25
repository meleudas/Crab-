import { type Account, type Category, type LocalDate, money } from '@crab/core';

/**
 * Household для eval: стандартне дерево категорій (як private.seed_default_categories) і
 * типові рахунки пари. Id детерміновані, щоб очікування в наборі фраз були читабельні.
 */
const TREE: readonly (readonly [string, 'expense' | 'income', readonly string[]])[] = [
  ['Їжа', 'expense', ['Продукти', 'Кафе й ресторани', 'Доставка їжі']],
  ['Житло', 'expense', ['Оренда', 'Комунальні послуги', 'Ремонт і облаштування']],
  ['Транспорт', 'expense', ['Пальне', 'Таксі', 'Громадський транспорт', 'Обслуговування авто']],
  ["Здоров'я", 'expense', ['Аптека', 'Лікарі', 'Спорт']],
  ['Покупки', 'expense', ['Одяг і взуття', 'Техніка', 'Побутові товари']],
  ['Розваги та відпочинок', 'expense', ['Кіно й події', 'Хобі', 'Подорожі']],
  ["Зв'язок і підписки", 'expense', ["Мобільний зв'язок та інтернет", 'Підписки']],
  ['Освіта', 'expense', ['Курси', 'Книги']],
  ["Сім'я та діти", 'expense', ['Діти', 'Подарунки', 'Тварини']],
  ['Фінансові витрати', 'expense', ['Комісії банку', 'Податки', 'Відсотки за кредитом']],
  ['Без категорії', 'expense', []],
  ['Зарплата', 'income', []],
  ['Фріланс і підробіток', 'income', []],
  ['Подарунки отримані', 'income', []],
  ['Кешбек і повернення', 'income', []],
  ['Інший дохід', 'income', []],
];

function account(
  id: string,
  name: string,
  type: Account['type'],
  currency: 'UAH' | 'USD' = 'UAH',
  sortOrder = 0,
): Account {
  return {
    id,
    householdId: 'eval',
    name,
    type,
    currency,
    openingBalance: money(0n, currency),
    isActive: true,
    sortOrder,
    archived: false,
  };
}

export function evalFixture(): {
  today: LocalDate;
  accounts: Account[];
  categories: Category[];
} {
  const categories: Category[] = [];
  let n = 0;
  for (const [name, kind, children] of TREE) {
    const id = `cat:${name}`;
    categories.push({
      id,
      householdId: 'eval',
      parentId: null,
      kind,
      name,
      icon: null,
      isSystem: true,
      sortOrder: ++n,
      archived: false,
    });
    for (const child of children) {
      categories.push({
        id: `cat:${child}`,
        householdId: 'eval',
        parentId: id,
        kind,
        name: child,
        icon: null,
        isSystem: true,
        sortOrder: ++n,
        archived: false,
      });
    }
  }
  return {
    today: '2026-11-24' as LocalDate,
    accounts: [
      account('mono', 'Моно', 'card', 'UAH', 1),
      account('privat', 'Приват', 'card', 'UAH', 2),
      account('cash', 'Готівка', 'cash', 'UAH', 3),
      account('usd', 'Долари', 'cash', 'USD', 4),
      account('save', 'Накопичувальний', 'savings', 'UAH', 5),
    ],
    categories,
  };
}
