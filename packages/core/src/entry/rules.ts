import type { CategoryRule } from '../app/model.js';
import { normalizeWord } from './match.js';

/**
 * Особисті правила категоризації (SPEC M5, рішення фази 5): користувач виправив категорію →
 * запам'ятовуємо «слово/merchant → категорія». Порядок застосування: правила користувача →
 * AI / словник ключових слів → «Без категорії».
 */

/** Службові слова, які не можуть бути «предметом» запису. */
const SKIP = new Set([
  'з',
  'із',
  'зі',
  'на',
  'в',
  'у',
  'до',
  'за',
  'і',
  'й',
  'та',
  'для',
  'грн',
  'гривень',
  'гривні',
  'uah',
  'usd',
  'eur',
  'дол',
  'долар',
  'доларів',
  'євро',
  'бакс',
  'баксів',
  'к',
  'k',
  'тис',
  'сьогодні',
  'вчора',
  'позавчора',
  'учора',
  'переказ',
  'отримав',
  'отримала',
  'витратив',
  'витратила',
  'купив',
  'купила',
  'заплатив',
  'заплатила',
]);

function words(text: string): string[] {
  return text
    .split(/[\s,;:!?()«»"]+/)
    .map(normalizeWord)
    .filter((w) => w.length > 0);
}

/** Нормалізований шаблон правила або null, якщо з тексту нічого не лишилось. */
export function rulePattern(text: string): string | null {
  const out = words(text).join(' ').slice(0, 80).trim();
  return out.length >= 2 ? out : null;
}

const isSubjectWord = (w: string) => /\p{L}{2,}/u.test(w) && !/\d/.test(w) && !SKIP.has(w);

/**
 * «Предмет» запису для навчання: merchant, якщо відомий, інакше перше змістовне слово
 * нотатки чи сирого тексту («кава 65» → «кава», «продукти 1250 сільпо» → «продукти»).
 */
export function ruleSubject(input: {
  readonly merchant?: string | null;
  readonly note?: string | null;
  readonly raw: string;
}): string | null {
  const merchant = input.merchant ? rulePattern(input.merchant) : null;
  if (merchant) return merchant;
  for (const source of [input.note ?? '', input.raw]) {
    const first = words(source).find(isSubjectWord);
    if (first) return first;
  }
  return null;
}

/** Одне слово з різними закінченнями: «кава»/«каву», «сільпо»/«сільпо». */
function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min < 4) return false;
  const len = Math.max(3, min - 2);
  return a.slice(0, len) === b.slice(0, len) && Math.abs(a.length - b.length) <= 2;
}

/**
 * Правило, що підходить до тексту (сирий текст + merchant). Довші шаблони важливіші;
 * за рівності — свіжіше оновлене.
 */
export function matchCategoryRule(
  text: string,
  rules: readonly CategoryRule[],
): CategoryRule | null {
  const ws = words(text);
  const joined = ` ${ws.join(' ')} `;
  const hits = rules.filter((r) => {
    const parts = r.pattern.split(' ');
    if (parts.length > 1) return joined.includes(` ${r.pattern} `);
    return ws.some((w) => sameStem(w, r.pattern));
  });
  hits.sort(
    (a, b) => b.pattern.length - a.pattern.length || b.updatedAt.localeCompare(a.updatedAt),
  );
  return hits[0] ?? null;
}
