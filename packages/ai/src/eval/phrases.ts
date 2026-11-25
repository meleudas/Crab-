/**
 * Фіксований набір фраз для eval парсера (SPEC §9 фаза 5: ≥85% на 50 фразах; §10 AI eval).
 * «Сьогодні» = 2026-11-24 (вівторок). Поле не вказане → очікуємо null (модель не повинна вигадувати).
 * Змінюєш промпт або правила — проганяй `pnpm --filter @crab/ai eval` (з OPENROUTER_API_KEY — і для AI).
 */
export interface EvalPhrase {
  readonly text: string;
  readonly kind: 'expense' | 'income' | 'transfer';
  /** Десяткова сума або 'ambiguous' (бот має перепитати). */
  readonly amount: string;
  readonly currency?: 'UAH' | 'USD' | 'EUR';
  /** Явна дата в тексті. */
  readonly date?: string;
  /** Назва категорії (для витрат/доходів); не вказано — null. */
  readonly category?: string;
  readonly account?: string;
  readonly from?: string;
  readonly to?: string;
}

export const EVAL_PHRASES: readonly EvalPhrase[] = [
  { text: 'кава 65', kind: 'expense', amount: '65', category: 'Кафе й ресторани' },
  {
    text: 'таксі 240 вчора',
    kind: 'expense',
    amount: '240',
    category: 'Таксі',
    date: '2026-11-23',
  },
  { text: 'продукти 1250 сільпо', kind: 'expense', amount: '1250', category: 'Продукти' },
  {
    text: 'продукти 1 250,50 з моно',
    kind: 'expense',
    amount: '1250.5',
    category: 'Продукти',
    account: 'mono',
  },
  { text: 'зарплата +35к', kind: 'income', amount: '35000', category: 'Зарплата' },
  {
    text: 'переказ 2000 моно → готівка',
    kind: 'transfer',
    amount: '2000',
    from: 'mono',
    to: 'cash',
  },
  {
    text: 'перекинув 5000 з моно на накопичувальний',
    kind: 'transfer',
    amount: '5000',
    from: 'mono',
    to: 'save',
  },
  {
    text: 'обід 320 з привату',
    kind: 'expense',
    amount: '320',
    category: 'Кафе й ресторани',
    account: 'privat',
  },
  { text: 'аптека 180', kind: 'expense', amount: '180', category: 'Аптека' },
  { text: 'бензин 1500', kind: 'expense', amount: '1500', category: 'Пальне' },
  { text: 'netflix 299', kind: 'expense', amount: '299', category: 'Підписки' },
  { text: 'uklon 150', kind: 'expense', amount: '150', category: 'Таксі' },
  { text: 'атб 430', kind: 'expense', amount: '430', category: 'Продукти' },
  { text: 'комуналка 2300', kind: 'expense', amount: '2300', category: 'Комунальні послуги' },
  { text: 'оренда 15000', kind: 'expense', amount: '15000', category: 'Оренда' },
  {
    text: 'кіно 400 позавчора',
    kind: 'expense',
    amount: '400',
    category: 'Кіно й події',
    date: '2026-11-22',
  },
  { text: 'кешбек 120', kind: 'income', amount: '120', category: 'Кешбек і повернення' },
  {
    text: 'фріланс 500$',
    kind: 'income',
    amount: '500',
    currency: 'USD',
    category: 'Фріланс і підробіток',
  },
  { text: 'подарунок мамі 1000', kind: 'expense', amount: '1000', category: 'Подарунки' },
  { text: 'корм для кота 350', kind: 'expense', amount: '350', category: 'Тварини' },
  { text: 'книга 280', kind: 'expense', amount: '280', category: 'Книги' },
  { text: 'спортзал 900', kind: 'expense', amount: '900', category: 'Спорт' },
  {
    text: 'мобільний 250',
    kind: 'expense',
    amount: '250',
    category: "Мобільний зв'язок та інтернет",
  },
  {
    text: 'ліки 560 21.11',
    kind: 'expense',
    amount: '560',
    category: 'Аптека',
    date: '2026-11-21',
  },
  { text: 'доставка піци 450', kind: 'expense', amount: '450', category: 'Доставка їжі' },
  { text: 'ресторан 1.5к', kind: 'expense', amount: '1500', category: 'Кафе й ресторани' },
  { text: 'продукти 2 тис', kind: 'expense', amount: '2000', category: 'Продукти' },
  { text: 'кросівки 3200', kind: 'expense', amount: '3200', category: 'Одяг і взуття' },
  { text: 'навушники 2500', kind: 'expense', amount: '2500', category: 'Техніка' },
  { text: 'пральний порошок 180', kind: 'expense', amount: '180', category: 'Побутові товари' },
  { text: 'метро 8', kind: 'expense', amount: '8', category: 'Громадський транспорт' },
  { text: 'шиномонтаж 800', kind: 'expense', amount: '800', category: 'Обслуговування авто' },
  { text: 'готель 3000', kind: 'expense', amount: '3000', category: 'Подорожі' },
  { text: 'лікар 700', kind: 'expense', amount: '700', category: 'Лікарі' },
  { text: 'курс англійської 2000', kind: 'expense', amount: '2000', category: 'Курси' },
  { text: 'садочок 3000', kind: 'expense', amount: '3000', category: 'Діти' },
  { text: 'комісія банку 15', kind: 'expense', amount: '15', category: 'Комісії банку' },
  { text: 'податок 1800', kind: 'expense', amount: '1800', category: 'Податки' },
  {
    text: 'інтернет 200',
    kind: 'expense',
    amount: '200',
    category: "Мобільний зв'язок та інтернет",
  },
  { text: 'аванс 20000', kind: 'income', amount: '20000', category: 'Зарплата' },
  {
    text: 'зняв 3000 з моно на готівку',
    kind: 'transfer',
    amount: '3000',
    from: 'mono',
    to: 'cash',
  },
  {
    text: 'поповнив накопичувальний 10000 з привату',
    kind: 'transfer',
    amount: '10000',
    from: 'privat',
    to: 'save',
  },
  {
    text: 'кава 85 готівкою',
    kind: 'expense',
    amount: '85',
    category: 'Кафе й ресторани',
    account: 'cash',
  },
  {
    text: 'продукти 640 вчора готівкою',
    kind: 'expense',
    amount: '640',
    category: 'Продукти',
    date: '2026-11-23',
    account: 'cash',
  },
  { text: 'uber 210', kind: 'expense', amount: '210', category: 'Таксі' },
  {
    text: 'сільпо 1830 з моно',
    kind: 'expense',
    amount: '1830',
    category: 'Продукти',
    account: 'mono',
  },
  {
    text: 'підписка chatgpt 20$',
    kind: 'expense',
    amount: '20',
    currency: 'USD',
    category: 'Підписки',
  },
  {
    text: 'вечеря в ресторані 1350',
    kind: 'expense',
    amount: '1350',
    category: 'Кафе й ресторани',
  },
  { text: 'ремонт 5000', kind: 'expense', amount: '5000', category: 'Ремонт і облаштування' },
  { text: '1,250 продукти', kind: 'expense', amount: 'ambiguous', category: 'Продукти' },
];

/**
 * Відкладений набір (hold-out): перефразування, яких немає у словнику правил, — російською,
 * сумою словами, без дієслова переказу. Правила тут слабкі (очікувано), саме для цього AI.
 * Не використовується для налаштування правил.
 */
export const EVAL_HOLDOUT: readonly EvalPhrase[] = [
  {
    text: 'заплатив за світло 1200',
    kind: 'expense',
    amount: '1200',
    category: 'Комунальні послуги',
  },
  {
    text: 'вчора в атб лишив 430',
    kind: 'expense',
    amount: '430',
    category: 'Продукти',
    date: '2026-11-23',
  },
  { text: 'сто гривень на каву', kind: 'expense', amount: '100', category: 'Кафе й ресторани' },
  { text: 'получил зарплату 30 тыс', kind: 'income', amount: '30000', category: 'Зарплата' },
  {
    text: 'поклав 5к в скарбничку з моно',
    kind: 'transfer',
    amount: '5000',
    from: 'mono',
    to: 'save',
  },
  {
    text: 'оплатив київстар 250',
    kind: 'expense',
    amount: '250',
    category: "Мобільний зв'язок та інтернет",
  },
  {
    text: 'у понеділок кіно 300',
    kind: 'expense',
    amount: '300',
    category: 'Кіно й події',
    date: '2026-11-23',
  },
  { text: 'glovo суші 690', kind: 'expense', amount: '690', category: 'Доставка їжі' },
  { text: 'bolt додому 185', kind: 'expense', amount: '185', category: 'Таксі' },
  { text: 'заправився на 1200 окко', kind: 'expense', amount: '1200', category: 'Пальне' },
  { text: 'spotify 5 євро', kind: 'expense', amount: '5', currency: 'EUR', category: 'Підписки' },
  { text: 'віддав за квартиру 16 000', kind: 'expense', amount: '16000', category: 'Оренда' },
  { text: 'купив синові іграшку 450', kind: 'expense', amount: '450', category: 'Діти' },
  { text: 'ветеринар для собаки 900', kind: 'expense', amount: '900', category: 'Тварини' },
  { text: 'продав старий телефон 3000', kind: 'income', amount: '3000', category: 'Інший дохід' },
  { text: 'мама подарувала 2000', kind: 'income', amount: '2000', category: 'Подарунки отримані' },
  {
    text: 'стоматолог 2 500 приватом',
    kind: 'expense',
    amount: '2500',
    category: 'Лікарі',
    account: 'privat',
  },
  { text: 'з привату на моно 1500', kind: 'transfer', amount: '1500', from: 'privat', to: 'mono' },
  {
    text: 'обід з колегами 640 вчора',
    kind: 'expense',
    amount: '640',
    category: 'Кафе й ресторани',
    date: '2026-11-23',
  },
  { text: 'абонемент у басейн 1100', kind: 'expense', amount: '1100', category: 'Спорт' },
];
