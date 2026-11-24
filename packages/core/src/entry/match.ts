import type { Account, AccountType, Category } from '../app/model.js';

const TRANSLIT: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'h',
  ґ: 'g',
  д: 'd',
  е: 'e',
  є: 'ie',
  ж: 'zh',
  з: 'z',
  и: 'i',
  і: 'i',
  ї: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ь: '',
  ю: 'iu',
  я: 'ia',
  ы: 'i',
  э: 'e',
  ё: 'io',
  ъ: '',
};

/** Нижній регістр без пунктуації по краях; апострофи уніфіковані. */
export function normalizeWord(word: string): string {
  return word
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Груба латинізація для порівняння назв: «моно» ≈ «Mono», «приват» ≈ «Privat».
 * Не для показу — лише ключ порівняння (y→i, kh→h, без апострофів).
 */
export function latinKey(text: string): string {
  let out = '';
  for (const ch of normalizeWord(text)) out += TRANSLIT[ch] ?? ch;
  return out
    .replace(/kh/g, 'h')
    .replace(/y/g, 'i')
    .replace(/'/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/** Основа слова для відмінків: «подушку» → «подуш», «картки» → «карт». */
function stem(word: string): string {
  const w = normalizeWord(word);
  return w.length <= 4 ? w : w.slice(0, Math.max(4, w.length - 2));
}

function wordsOf(name: string): string[] {
  return name
    .split(/[\s\-/]+/)
    .map(normalizeWord)
    .filter((w) => w.length > 0);
}

function nameMatches(word: string, name: string): boolean {
  const w = normalizeWord(word);
  if (w.length < 3) return false;
  const s = stem(w);
  const sLat = latinKey(s);
  for (const part of [normalizeWord(name), ...wordsOf(name)]) {
    if (part === w || part.startsWith(s)) return true;
    const partLat = latinKey(part);
    if (sLat.length >= 3 && partLat.startsWith(sLat)) return true;
  }
  return false;
}

/** Слова-типи рахунку: «з картки», «готівкою», «на накопичувальний». */
const TYPE_STEMS: readonly (readonly [string, AccountType])[] = [
  ['картк', 'card'],
  ['карт', 'card'],
  ['card', 'card'],
  ['готів', 'cash'],
  ['кеш', 'cash'],
  ['cash', 'cash'],
  ['налик', 'cash'],
  ['накопич', 'savings'],
  ['депозит', 'savings'],
  ['скарбнич', 'savings'],
  ['банк', 'bank'],
  ['борг', 'debt'],
  ['кредит', 'debt'],
];

function typeOfWord(word: string): AccountType | null {
  const w = normalizeWord(word);
  if (w.length < 3) return null;
  for (const [s, type] of TYPE_STEMS) if (w.startsWith(s)) return type;
  return null;
}

/** Рахунок за словом: спершу назва, потім тип (якщо рахунок цього типу один або перший за порядком). */
export function matchAccount(word: string, accounts: readonly Account[]): Account | null {
  const active = accounts.filter((a) => !a.archived && a.isActive);
  const byName = active.filter((a) => nameMatches(word, a.name));
  if (byName.length > 0) return byName[0] ?? null;
  const type = typeOfWord(word);
  if (!type) return null;
  return active.find((a) => a.type === type) ?? null;
}

/**
 * Ключові слова → назви системних категорій (дефолтне дерево household).
 * Ключ ≤ 3 літер — лише точний збіг; довший — префікс слова.
 */
const CATEGORY_KEYWORDS: readonly (readonly [string, readonly string[]])[] = [
  ['Продукти', ['продукт', 'сільпо', 'атб', 'новус', 'ашан', 'фора', 'варус', 'супермаркет']],
  [
    'Кафе й ресторани',
    [
      'кава',
      'каву',
      'кафе',
      'ресторан',
      'обід',
      'вечеря',
      'сніданок',
      'піца',
      'бар',
      'ланч',
      "кав'ярн",
    ],
  ],
  ['Доставка їжі', ['доставк', 'glovo', 'глово']],
  ['Таксі', ['таксі', 'uber', 'убер', 'bolt', 'болт', 'uklon', 'уклон']],
  ['Пальне', ['бензин', 'пальне', 'дизель', 'заправк', 'wog', 'окко', 'okko']],
  ['Громадський транспорт', ['проїзд', 'автобус', 'маршрутк', 'трамва', 'тролейбус', 'метро']],
  ['Аптека', ['аптек', 'ліки']],
  ['Лікарі', ['лікар', 'стоматолог', 'аналіз']],
  ['Спорт', ['спортзал', 'фітнес', 'басейн', 'зал']],
  ['Одяг і взуття', ['одяг', 'взутт', 'кросівк', 'куртк']],
  ['Техніка', ['техніка', 'ноутбук', 'телефон', 'навушник']],
  ['Побутові товари', ['побут', 'порошок', 'миючі', 'засоби', 'серветк']],
  ['Обслуговування авто', ['шиномонтаж', 'сто', 'автомийк', 'мийк', 'техогляд']],
  ['Подорожі', ['готель', 'хостел', 'airbnb', 'квиток', 'квитки', 'авіа']],
  ['Діти', ['садоч', 'садок', 'дитя', 'дитин', 'школ', 'іграшк']],
  ['Оренда', ['оренд', 'квартплат']],
  ['Комунальні послуги', ['комуналк', 'комунальн', 'світло', 'газ', 'вода', 'опалення']],
  [
    "Мобільний зв'язок та інтернет",
    ['мобільн', 'інтернет', 'київстар', 'vodafone', 'водафон', 'lifecell'],
  ],
  ['Підписки', ['підписк', 'netflix', 'spotify', 'youtube']],
  ['Кіно й події', ['кіно', 'концерт', 'театр']],
  ['Подарунки', ['подарун']],
  ['Тварини', ['корм', 'ветеринар']],
  ['Книги', ['книг']],
  ['Курси', ['курс']],
  ['Зарплата', ['зарплат', 'зп', 'аванс', 'salary']],
  ['Фріланс і підробіток', ['фріланс', 'підробіт']],
  ['Кешбек і повернення', ['кешбек', 'cashback', 'повернення']],
  ['Інший дохід', ['дохід']],
];

function keywordHit(word: string, keyword: string): boolean {
  return keyword.length <= 3 ? word === keyword : word.startsWith(keyword);
}

/** Категорія за словом: точна/основа назви категорії household, потім словник ключових слів. */
export function matchCategory(word: string, categories: readonly Category[]): Category | null {
  const w = normalizeWord(word);
  if (w.length < 2) return null;
  const active = categories.filter((c) => !c.archived);
  // листові категорії мають пріоритет над батьківськими
  const leafFirst = [...active].sort(
    (a, b) => Number(a.parentId === null) - Number(b.parentId === null),
  );
  if (w.length >= 4) {
    const byName = leafFirst.find((c) => nameMatches(w, c.name));
    if (byName) return byName;
  }
  for (const [name, keywords] of CATEGORY_KEYWORDS) {
    if (keywords.some((k) => keywordHit(w, k))) {
      const hit = active.find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (hit) return hit;
    }
  }
  return null;
}
