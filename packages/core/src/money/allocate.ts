import { DomainError } from '../errors.js';
import { type Money, money } from './money.js';

export class InvalidAllocationError extends DomainError {
  constructor(message: string) {
    super('INVALID_ALLOCATION', message);
  }
}

/**
 * Розподіляє суму пропорційно цілим вагам без втрати копійок (метод найбільших залишків).
 *
 * Гарантії:
 * - сума частин === вихідна сума (інваріант «сума позицій = тотал чека»);
 * - кожна частина відрізняється від точної пропорції менш ніж на 1 мінімальну одиницю;
 * - детермінованість: при рівних залишках зайва копійка йде частині з меншим індексом;
 * - для від'ємної суми розподіл дзеркальний (знак частин = знак суми).
 *
 * Ваги — невід'ємні цілі (наприклад, суми позицій у копійках), хоча б одна > 0.
 */
export function allocate(total: Money, weights: readonly (bigint | number)[]): Money[] {
  if (weights.length === 0) throw new InvalidAllocationError('At least one weight is required');
  const w = weights.map((x) => {
    if (typeof x === 'number' && !Number.isSafeInteger(x)) {
      throw new InvalidAllocationError(`Weights must be integers, got ${String(x)}`);
    }
    const b = BigInt(x);
    if (b < 0n) throw new InvalidAllocationError('Weights must be non-negative');
    return b;
  });
  const weightSum = w.reduce((acc, x) => acc + x, 0n);
  if (weightSum === 0n) throw new InvalidAllocationError('Sum of weights must be positive');

  const negative = total.amount < 0n;
  const amount = negative ? -total.amount : total.amount;

  const shares = w.map((x) => (amount * x) / weightSum);
  const remainders = w.map((x, i) => ({ i, r: (amount * x) % weightSum }));
  let leftover = amount - shares.reduce((acc, x) => acc + x, 0n);

  // Найбільші залишки отримують по одній копійці; стабільне сортування → менший індекс першим.
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (leftover === 0n) break;
    shares[i] = (shares[i] ?? 0n) + 1n;
    leftover -= 1n;
  }

  return shares.map((s) => money(negative ? -s : s, total.currency));
}

/** Ділить суму на `parts` рівних частин (різниця між частинами ≤ 1 копійка). */
export function splitEvenly(total: Money, parts: number): Money[] {
  if (!Number.isSafeInteger(parts) || parts < 1) {
    throw new InvalidAllocationError(`parts must be a positive integer, got ${String(parts)}`);
  }
  return allocate(
    total,
    Array.from({ length: parts }, () => 1n),
  );
}
