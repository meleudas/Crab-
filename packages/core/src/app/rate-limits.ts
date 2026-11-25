// Фаза 10 (рішення 64): ліміти частоти запитів на household — спільні для всіх учасників і каналів.
// Ті самі числа зашиті в public.consume_rate_limit (джерело істини — БД; тест звіряє).

export type RateBucket = 'bot' | 'ai';

export interface RateLimitRule {
  /** Скільки подій дозволено за вікно. */
  readonly limit: number;
  /** Довжина фіксованого вікна, секунди. */
  readonly windowSec: number;
}

/**
 * - `bot` — вхідні повідомлення боту від household (текст, голос, фото): 60 за 5 хв;
 * - `ai` — запити, що кличуть модель (розбір тексту, голос, чек, питання порадника з бота чи web): 60 за годину.
 */
export const RATE_LIMITS: Readonly<Record<RateBucket, RateLimitRule>> = {
  bot: { limit: 60, windowSec: 300 },
  ai: { limit: 60, windowSec: 3600 },
};

export interface RateLimitResult {
  readonly allowed: boolean;
  /** Подій у поточному вікні разом із цією. */
  readonly hits: number;
  readonly limit: number;
  /** Через скільки секунд почнеться нове вікно. */
  readonly retryAfterSec: number;
}

/** Початок фіксованого вікна і скільки до наступного (мс від epoch). */
export function rateWindow(
  nowMs: number,
  windowSec: number,
): { startMs: number; retryAfterSec: number } {
  const w = windowSec * 1000;
  const startMs = Math.floor(nowMs / w) * w;
  return { startMs, retryAfterSec: Math.max(1, Math.ceil((startMs + w - nowMs) / 1000)) };
}

/** «за 3 хв» / «за 1 год» — для повідомлень користувачу. */
export function retryAfterText(sec: number): string {
  if (sec < 60) return `${String(Math.max(1, sec))} с`;
  const min = Math.ceil(sec / 60);
  if (min < 60) return `${String(min)} хв`;
  return `${String(Math.ceil(min / 60))} год`;
}
