import type { CurrencyCode } from './currency.js';

/**
 * Курс у формі й списку показуємо «по-людськи»: скільки базової валюти за 1 одиницю іноземної
 * (45,08 грн за 1 $), а не 0,0222 $ за 1 грн. Ядро і БД зберігають курс «to за 1 from».
 */
export function rateUnit(from: CurrencyCode, to: CurrencyCode, base: CurrencyCode) {
  // одиниця — іноземна валюта; якщо обидві іноземні — валюта списання
  const unit = from === base ? to : from;
  const quote = unit === from ? to : from;
  return { unit, quote, inverted: unit === to };
}

const DECIMALS = 10;

/**
 * 1 / x для десяткового рядка без float: 10 знаків після коми, округлення half-up.
 * Некоректний рядок повертається як є — його відхилить валідація ядра.
 */
export function invertRate(input: string): string {
  const value = input.trim().replace(',', '.');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!m) return value;
  const intPart = m[1] ?? '0';
  const frac = m[2] ?? '';
  const scaled = BigInt(intPart + frac);
  if (scaled === 0n) return value;
  const numerator = 10n ** BigInt(frac.length + DECIMALS);
  const q = (numerator * 2n + scaled) / (scaled * 2n);
  const digits = q.toString().padStart(DECIMALS + 1, '0');
  return `${digits.slice(0, -DECIMALS)}.${digits.slice(-DECIMALS)}`;
}

/** Курс збереженого переказу для показу: [кількість quote за 1 unit, unit, quote]. */
export function displayRate(
  rate: string,
  from: CurrencyCode,
  to: CurrencyCode,
  base: CurrencyCode,
): { value: string; unit: CurrencyCode; quote: CurrencyCode } {
  const { unit, quote, inverted } = rateUnit(from, to, base);
  return { value: inverted ? String(1 / Number(rate)) : rate, unit, quote };
}
