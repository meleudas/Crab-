/**
 * Перевірка «числа — лише з інструментів» (рішення фази 9): кожне число у відповіді моделі має
 * трапитися в результатах інструментів (або в питанні користувача). Без LLM — детерміновано.
 */

const SPACE = '[ \\u00a0\\u202f]';
/** dd.mm.yyyy, dd.mm (дата) і yyyy-mm-dd. */
const DATE_DMY = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g;
const DATE_ISO = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const DATE_DM = /\b(\d{1,2})\.(\d{2})\b(?![.,]?\d)/g;
/** 12 345,67 · 12345.67 · 1 250 · 7 */
const NUMBER = new RegExp(`\\d{1,3}(?:${SPACE}\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?`, 'g');
/** Одиниці, після яких навіть мале ціле — це сума/відсоток, а не «3 категорії». */
const UNIT_AFTER = new RegExp(`^${SPACE}?(?:%|грн|₴|\\$|€|zł|uah|usd|eur|pln|тис|млн|k\\b)`, 'i');
const UNIT_BEFORE = /(?:\$|€|₴)\s?$/;

function canonical(raw: string): string {
  let s = raw.replace(/[ \u00a0\u202f]/g, '').replace(',', '.');
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  s = s.replace(/^0+(?=\d)/, '');
  return s === '' ? '0' : s;
}

function pad(n: string): string {
  return n.padStart(2, '0');
}

export interface ExtractedNumbers {
  /** Канонічні числа: «12345.6», «40». */
  readonly numbers: Set<string>;
  /** Дати ISO та «MM-DD» (для дат без року). */
  readonly dates: Set<string>;
}

/** Витягає дати й числа з тексту (дати — окремо, щоб «01.11» не стало числом 1.11). */
export function extractNumbers(text: string): ExtractedNumbers {
  const dates = new Set<string>();
  let rest = text.replace(DATE_ISO, (_m, y: string, mo: string, d: string) => {
    dates.add(`${y}-${mo}-${d}`);
    dates.add(`${mo}-${d}`);
    return ' ';
  });
  rest = rest.replace(DATE_DMY, (_m, d: string, mo: string, y: string) => {
    dates.add(`${y}-${pad(mo)}-${pad(d)}`);
    dates.add(`${pad(mo)}-${pad(d)}`);
    return ' ';
  });
  rest = rest.replace(DATE_DM, (_m, d: string, mo: string) => {
    if (Number(mo) > 12 || Number(d) > 31 || Number(d) === 0) return _m;
    dates.add(`${pad(mo)}-${pad(d)}`);
    return ' ';
  });
  const numbers = new Set<string>();
  for (const m of rest.matchAll(NUMBER)) numbers.add(canonical(m[0]));
  return { numbers, dates };
}

export interface GroundingResult {
  readonly ok: boolean;
  /** Числа (як у тексті), яких немає в джерелах. */
  readonly ungrounded: readonly string[];
}

/**
 * Перевіряє відповідь: усі числа й дати мають бути в `sources` (результати інструментів, питання).
 * Виняток — малі цілі (≤ 12) без грошової одиниці чи «%» поруч: «3 категорії», «2 рази».
 */
export function checkGrounding(answer: string, sources: readonly string[]): GroundingResult {
  const allowed = { numbers: new Set<string>(), dates: new Set<string>() };
  for (const s of sources) {
    const e = extractNumbers(s);
    for (const n of e.numbers) allowed.numbers.add(n);
    for (const d of e.dates) allowed.dates.add(d);
  }
  const ungrounded: string[] = [];
  let rest = answer;
  const dateCheck = (raw: string, keys: string[]) => {
    if (!keys.some((k) => allowed.dates.has(k))) ungrounded.push(raw);
    return ' ';
  };
  rest = rest.replace(DATE_ISO, (m, y: string, mo: string, d: string) =>
    dateCheck(m, [`${y}-${mo}-${d}`]),
  );
  rest = rest.replace(DATE_DMY, (m, d: string, mo: string, y: string) =>
    dateCheck(m, [`${y}-${pad(mo)}-${pad(d)}`]),
  );
  rest = rest.replace(DATE_DM, (m, d: string, mo: string) => {
    if (Number(mo) > 12 || Number(d) > 31 || Number(d) === 0) return m;
    return dateCheck(m, [`${pad(mo)}-${pad(d)}`]);
  });
  for (const m of rest.matchAll(NUMBER)) {
    const raw = m[0];
    const value = canonical(raw);
    if (allowed.numbers.has(value)) continue;
    const at = m.index;
    const after = rest.slice(at + raw.length, at + raw.length + 5);
    const before = rest.slice(Math.max(0, at - 2), at);
    const small = /^\d+$/.test(value) && Number(value) <= 12;
    if (small && !UNIT_AFTER.test(after) && !UNIT_BEFORE.test(before)) continue;
    ungrounded.push(raw.trim());
  }
  return { ok: ungrounded.length === 0, ungrounded };
}
