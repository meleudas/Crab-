/**
 * Режими округлення для цілочисельного ділення.
 *
 * - `half-even` (банківське, за замовчуванням): .5 → до найближчого парного. Не накопичує
 *   систематичну похибку на великій кількості операцій (FX, розподіл).
 * - `half-up`: .5 → від нуля (як «у школі»; симетрично для від'ємних).
 * - `floor` / `ceil`: до −∞ / +∞.
 * - `trunc`: до нуля.
 */
export type RoundingMode = 'half-even' | 'half-up' | 'floor' | 'ceil' | 'trunc';

export const DEFAULT_ROUNDING: RoundingMode = 'half-even';

/** Ділення bigint на bigint з явним режимом округлення. `denominator` ≠ 0. */
export function divRound(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode = DEFAULT_ROUNDING,
): bigint {
  if (denominator === 0n) throw new RangeError('Division by zero');
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  const q = numerator / denominator; // bigint ділення обрізає до нуля
  const r = numerator % denominator; // знак = знак numerator
  if (r === 0n) return q;

  const negative = numerator < 0n;
  switch (mode) {
    case 'trunc':
      return q;
    case 'floor':
      return negative ? q - 1n : q;
    case 'ceil':
      return negative ? q : q + 1n;
    case 'half-up':
    case 'half-even': {
      const twiceRemainder = (r < 0n ? -r : r) * 2n;
      const awayFromZero = negative ? q - 1n : q + 1n;
      if (twiceRemainder > denominator) return awayFromZero;
      if (twiceRemainder < denominator) return q;
      // рівно половина
      if (mode === 'half-up') return awayFromZero;
      return q % 2n === 0n ? q : awayFromZero;
    }
  }
}
