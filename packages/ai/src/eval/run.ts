import type { ParsedEntry } from '@crab/core';
import type { AiEntryResult } from '../entry-parser.js';
import { evalFixture } from './fixture.js';
import { EVAL_PHRASES, type EvalPhrase } from './phrases.js';

export type EvalField = 'kind' | 'amount' | 'currency' | 'date' | 'category' | 'account';

export interface EvalCase {
  readonly text: string;
  readonly ok: boolean;
  readonly wrong: readonly EvalField[];
  readonly parser: AiEntryResult['parser'];
}

export interface EvalReport {
  readonly total: number;
  readonly correct: number;
  /** Частка фраз, де ВСІ поля правильні. */
  readonly accuracy: number;
  /** Точність по кожному полю. */
  readonly fieldAccuracy: Readonly<Record<EvalField, number>>;
  readonly cases: readonly EvalCase[];
}

function normDecimal(s: string): string {
  const [int = '', frac = ''] = s.split('.');
  const f = frac.replace(/0+$/, '');
  return f ? `${int}.${f}` : int;
}

function check(p: EvalPhrase, e: ParsedEntry, categoryName: (id: string | null) => string | null) {
  const wrong: EvalField[] = [];
  if (e.kind === 'error')
    return ['kind', 'amount', 'currency', 'date', 'category', 'account'] as EvalField[];
  const kind = e.kind === 'transfer' ? 'transfer' : e.type;
  if (kind !== p.kind) wrong.push('kind');
  const amount = e.amount.kind === 'ambiguous' ? 'ambiguous' : normDecimal(e.amount.value);
  if (amount !== p.amount) wrong.push('amount');
  if (
    (e.currency ?? null) !== (p.currency ?? null) &&
    !(p.currency === undefined && e.currency === 'UAH')
  )
    wrong.push('currency');
  if ((e.localDate ?? null) !== (p.date ?? null)) wrong.push('date');
  if (e.kind === 'transfer') {
    if (e.fromAccountId !== (p.from ?? null) || e.toAccountId !== (p.to ?? null))
      wrong.push('account');
  } else {
    if (categoryName(e.categoryId) !== (p.category ?? null)) wrong.push('category');
    if (e.accountId !== (p.account ?? null)) wrong.push('account');
  }
  return wrong;
}

/** Проганяє набір фраз через парсер і рахує точність (фраза правильна, якщо правильні всі поля). */
export async function evaluateParser(
  parse: (text: string, ctx: ReturnType<typeof evalFixture>) => Promise<AiEntryResult>,
  phrases: readonly EvalPhrase[] = EVAL_PHRASES,
): Promise<EvalReport> {
  const ctx = evalFixture();
  const names = new Map(ctx.categories.map((c) => [c.id, c.name]));
  const categoryName = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const cases: EvalCase[] = [];
  const fields: EvalField[] = ['kind', 'amount', 'currency', 'date', 'category', 'account'];
  const fieldWrong = new Map<EvalField, number>(fields.map((f) => [f, 0]));
  for (const p of phrases) {
    const result = await parse(p.text, ctx);
    const wrong = check(p, result.entry, categoryName);
    for (const f of wrong) fieldWrong.set(f, (fieldWrong.get(f) ?? 0) + 1);
    cases.push({ text: p.text, ok: wrong.length === 0, wrong, parser: result.parser });
  }
  const total = phrases.length;
  const correct = cases.filter((c) => c.ok).length;
  const fieldAccuracy = Object.fromEntries(
    fields.map((f) => [f, total === 0 ? 0 : 1 - (fieldWrong.get(f) ?? 0) / total]),
  ) as Record<EvalField, number>;
  return { total, correct, accuracy: total === 0 ? 0 : correct / total, fieldAccuracy, cases };
}
