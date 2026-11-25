/**
 * Розбір сум, записаних словами (українською або англійською): «сто гривень», «дві тисячі»,
 * «one hundred». Потрібно, щоб модель не могла підставити суму, якої немає ні цифрами, ні словами.
 */

const ONES: Readonly<Record<string, number>> = {
  нуль: 0,
  один: 1,
  одна: 1,
  одне: 1,
  одну: 1,
  два: 2,
  дві: 2,
  двi: 2,
  три: 3,
  чотири: 4,
  "п'ять": 5,
  'п’ять': 5,
  шість: 6,
  сiм: 7,
  сім: 7,
  вісім: 8,
  вiсiм: 8,
  "дев'ять": 9,
  'дев’ять': 9,
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};

const TEENS: Readonly<Record<string, number>> = {
  десять: 10,
  одинадцять: 11,
  дванадцять: 12,
  тринадцять: 13,
  чотирнадцять: 14,
  "п'ятнадцять": 15,
  'п’ятнадцять': 15,
  шістнадцять: 16,
  сімнадцять: 17,
  вісімнадцять: 18,
  "дев'ятнадцять": 19,
  'дев’ятнадцять': 19,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const TENS: Readonly<Record<string, number>> = {
  двадцять: 20,
  тридцять: 30,
  сорок: 40,
  "п'ятдесят": 50,
  'п’ятдесят': 50,
  шістдесят: 60,
  сімдесят: 70,
  вісімдесят: 80,
  "дев'яносто": 90,
  'дев’яносто': 90,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const HUNDREDS: Readonly<Record<string, number>> = {
  сто: 100,
  двісті: 200,
  двiстi: 200,
  триста: 300,
  чотириста: 400,
  "п'ятсот": 500,
  'п’ятсот': 500,
  шістсот: 600,
  сімсот: 700,
  вісімсот: 800,
  "дев'ятсот": 900,
  'дев’ятсот': 900,
};

const SCALES: Readonly<Record<string, number>> = {
  тисяча: 1000,
  тисячі: 1000,
  тисячi: 1000,
  тисяч: 1000,
  тис: 1000,
  мільйон: 1_000_000,
  мільйона: 1_000_000,
  мільйонів: 1_000_000,
  мільйони: 1_000_000,
  thousand: 1000,
  thousands: 1000,
  million: 1_000_000,
  millions: 1_000_000,
};

const HALF: Readonly<Record<string, number>> = {
  півтора: 1.5,
  півтори: 1.5,
};

function normalizeWord(w: string): string {
  return w
    .toLocaleLowerCase('uk')
    .replace(/ї/g, 'і')
    .replace(/['ʼ’`´]/g, "'");
}

/**
 * Усі суми, які вдалося зібрати зі слів (десяткові рядки без зайвих нулів: «100», «1500»).
 * Ігнорує «і / and / та» між розрядами.
 */
export function amountsFromWords(text: string): Set<string> {
  const tokens = text
    .split(/[^\p{L}]+/u)
    .map(normalizeWord)
    .filter((w) => w.length > 0);
  const skip = new Set([
    'і',
    'й',
    'та',
    'and',
    'a',
    'грн',
    'гривень',
    'гривні',
    'гривня',
    'гривен',
  ]);
  const out = new Set<string>();
  let i = 0;
  while (i < tokens.length) {
    const start = i;
    let total = 0;
    let current = 0;
    let used = false;
    while (i < tokens.length) {
      const w = tokens[i] ?? '';
      if (skip.has(w) && used) {
        i += 1;
        continue;
      }
      const half = HALF[w];
      if (half !== undefined && !used) {
        const next = tokens[i + 1];
        const scale = next === undefined ? undefined : SCALES[next];
        current += half * (scale ?? 1);
        used = true;
        i += scale === undefined ? 1 : 2;
        continue;
      }
      const ones = ONES[w];
      if (ones !== undefined) {
        current += ones;
        used = true;
        i += 1;
        continue;
      }
      const teens = TEENS[w];
      if (teens !== undefined) {
        current += teens;
        used = true;
        i += 1;
        continue;
      }
      const tens = TENS[w];
      if (tens !== undefined) {
        current += tens;
        used = true;
        i += 1;
        continue;
      }
      const hundreds = HUNDREDS[w];
      if (hundreds !== undefined) {
        current += hundreds;
        used = true;
        i += 1;
        continue;
      }
      if (w === 'hundred' || w === 'hundreds') {
        current = (current === 0 ? 1 : current) * 100;
        used = true;
        i += 1;
        continue;
      }
      const scale = SCALES[w];
      if (scale !== undefined && used) {
        if (current === 0) current = 1;
        total += current * scale;
        current = 0;
        i += 1;
        continue;
      }
      break;
    }
    const value = total + current;
    if (used && value > 0) out.add(formatAmount(value));
    if (i === start) i += 1;
  }
  return out;
}

function formatAmount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '';
  const rounded = Math.round(n * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}
