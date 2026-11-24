import { type InstantInput, now } from './instant.js';
import { type LocalDate, addDays, localDateOf } from './local-date.js';
import { DEFAULT_TIME_ZONE } from './timezone.js';

/** Відносні слова → зсув у днях від «сьогодні» household. */
const RELATIVE_DAY_WORDS: ReadonlyMap<string, number> = new Map([
  ['сьогодні', 0],
  ['вчора', -1],
  ['учора', -1],
  ['позавчора', -2],
  ['завтра', 1],
  ['післязавтра', 2],
  ['today', 0],
  ['yesterday', -1],
  ['tomorrow', 1],
]);

function normalizeWord(word: string): string {
  return word
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
}

/** Зсув у днях для одного слова (`вчора` → -1) або null, якщо слово не відносна дата. */
export function relativeDayOffset(word: string): number | null {
  return RELATIVE_DAY_WORDS.get(normalizeWord(word)) ?? null;
}

/**
 * Перетворює відносне слово на локальну дату household.
 * «Сьогодні» визначається в таймзоні household, а НЕ в UTC: о 01:30 за Києвом (23:30 UTC
 * попереднього дня) «вчора» — це попередній київський день.
 */
export function resolveRelativeDay(
  word: string,
  timeZone: string = DEFAULT_TIME_ZONE,
  at: InstantInput = now(),
): LocalDate | null {
  const offset = relativeDayOffset(word);
  if (offset === null) return null;
  return addDays(localDateOf(at, timeZone), offset);
}

/**
 * Шукає перше відносне слово у фразі (`таксі 240 грн вчора`) і повертає дату та саме слово.
 * Повертає null, якщо такого слова немає.
 */
export function findRelativeDay(
  text: string,
  timeZone: string = DEFAULT_TIME_ZONE,
  at: InstantInput = now(),
): { word: string; date: LocalDate } | null {
  for (const token of text.split(/\s+/)) {
    const date = resolveRelativeDay(token, timeZone, at);
    if (date !== null) return { word: token, date };
  }
  return null;
}
