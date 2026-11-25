import type { Category, LocalDate } from '@crab/core';
import { createFakeAiProvider } from '../fake.js';
import type { JsonCompletionRequest } from '../provider.js';
import { type ReceiptParseResult, decimalToMinor, parseReceiptWithAi } from '../receipt-parser.js';

/**
 * Eval розпізнавання чеків (фаза 6). Очікування задаються людськими назвами категорій.
 * Синтетичний набір (10 чеків, відповіді «моделі» записані вручну) ганяє в CI весь конвеєр
 * перевірок без ключа; справжня точність — лише на реальних фото: `pnpm --filter @crab/ai eval:receipts <тека>`.
 */
export interface ReceiptExpectation {
  readonly merchant: string | null;
  /** YYYY-MM-DD */
  readonly date: string | null;
  /** «245.52» */
  readonly total: string;
  /** Категорії позицій у порядку чека (назва листової категорії або null). Не задано — не перевіряємо. */
  readonly items?: readonly { readonly name: string; readonly category: string | null }[];
}

export interface ReceiptEvalCase {
  readonly id: string;
  readonly expected: ReceiptExpectation;
}

export interface ReceiptCaseResult {
  readonly id: string;
  readonly ok: boolean;
  readonly wrong: readonly string[];
  readonly review: readonly string[];
}

export interface ReceiptEvalReport {
  readonly total: number;
  readonly correct: number;
  readonly accuracy: number;
  /** Частка правильних: сума, дата, магазин, категорії позицій (по рядках). */
  readonly fieldAccuracy: Readonly<Record<'total' | 'date' | 'merchant' | 'items', number>>;
  readonly cases: readonly ReceiptCaseResult[];
}

const norm = (s: string | null) => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Порівняти результат із очікуванням. Позиції — ≥ 80% правильних категорій. */
export function scoreReceipt(
  id: string,
  result: ReceiptParseResult,
  expected: ReceiptExpectation,
  categories: readonly Category[],
): ReceiptCaseResult & { itemsOk: number; itemsTotal: number } {
  if (!result.ok)
    return {
      id,
      ok: false,
      wrong: [result.reason],
      review: [],
      itemsOk: 0,
      itemsTotal: expected.items?.length ?? 0,
    };
  const r = result.receipt;
  const wrong: string[] = [];
  if (r.totalMinor !== decimalToMinor(expected.total, r.currency)) wrong.push('total');
  if (expected.date && r.purchasedOn !== expected.date) wrong.push('date');
  if (expected.merchant && !norm(r.merchant).includes(norm(expected.merchant)))
    wrong.push('merchant');
  let itemsOk = 0;
  const exp = expected.items ?? [];
  exp.forEach((e, i) => {
    const got = r.items[i];
    const name = categories.find((c) => c.id === got?.categoryId)?.name ?? null;
    if (got && name === e.category) itemsOk++;
  });
  if (exp.length > 0 && (itemsOk / exp.length < 0.8 || r.items.length !== exp.length))
    wrong.push('items');
  return { id, ok: wrong.length === 0, wrong, review: r.review, itemsOk, itemsTotal: exp.length };
}

export async function evaluateReceipts(
  cases: readonly ReceiptEvalCase[],
  parse: (c: ReceiptEvalCase) => Promise<ReceiptParseResult>,
  categories: readonly Category[],
): Promise<ReceiptEvalReport> {
  const results: (ReceiptCaseResult & { itemsOk: number; itemsTotal: number })[] = [];
  for (const c of cases) results.push(scoreReceipt(c.id, await parse(c), c.expected, categories));
  const share = (f: string) =>
    results.filter(
      (r) =>
        !r.wrong.includes(f) &&
        !r.wrong.some((w) => !['total', 'date', 'merchant', 'items'].includes(w)),
    ).length / Math.max(1, results.length);
  const itemsTotal = results.reduce((s, r) => s + r.itemsTotal, 0);
  const correct = results.filter((r) => r.ok).length;
  return {
    total: results.length,
    correct,
    accuracy: correct / Math.max(1, results.length),
    fieldAccuracy: {
      total: share('total'),
      date: share('date'),
      merchant: share('merchant'),
      items: itemsTotal === 0 ? 1 : results.reduce((s, r) => s + r.itemsOk, 0) / itemsTotal,
    },
    cases: results.map(({ id, ok, wrong, review }) => ({ id, ok, wrong, review })),
  };
}

// ------------------------------------------------------------------ синтетичний набір

interface SyntheticLine {
  readonly name: string;
  readonly amount: string;
  readonly category: string | null;
  readonly quantity?: string;
  readonly uncertain?: boolean;
}

interface SyntheticReceipt extends ReceiptEvalCase {
  /** Що «повернула модель» (категорії — назвами, у запиті підставляються аліаси). */
  readonly reply: {
    readonly merchant: string | null;
    readonly date: string | null;
    readonly total: string | null;
    readonly items: readonly SyntheticLine[];
    readonly uncertain?: readonly string[];
  };
}

const lines = (items: readonly SyntheticLine[]) =>
  items.map((i) => ({ name: i.name, category: i.category }));

function synthetic(
  id: string,
  merchant: string,
  date: string,
  total: string,
  items: readonly SyntheticLine[],
  overrides: Partial<SyntheticReceipt['reply']> & { expectedTotal?: string } = {},
): SyntheticReceipt {
  return {
    id,
    expected: { merchant, date, total: overrides.expectedTotal ?? total, items: lines(items) },
    reply: { merchant, date, total, items, ...overrides },
  };
}

export const SYNTHETIC_RECEIPTS: readonly SyntheticReceipt[] = [
  synthetic('atb-groceries-discount', 'АТБ', '2026-11-24', '245.52', [
    { name: 'Молоко 2,5% 0,9л', amount: '80.00', quantity: '2', category: 'Продукти' },
    { name: 'Знижка', amount: '-5.00', category: 'Продукти' },
    { name: 'Хліб Український', amount: '30.50', category: 'Продукти' },
    { name: 'Порошок пральний', amount: '140.02', category: 'Побутові товари' },
  ]),
  synthetic('silpo-mixed', 'Сільпо', '2026-11-23', '412.30', [
    { name: 'Банани', amount: '89.90', quantity: '1.236', category: 'Продукти' },
    { name: 'Сир твердий', amount: '182.40', category: 'Продукти' },
    { name: 'Серветки', amount: '40.00', category: 'Побутові товари' },
    { name: 'Корм для котів', amount: '100.00', category: 'Тварини' },
  ]),
  synthetic('wog-fuel-coffee', 'WOG', '2026-11-22', '1695.00', [
    { name: 'А-95 Mustang', amount: '1620.00', quantity: '30', category: 'Пальне' },
    { name: 'Кава американо', amount: '75.00', category: 'Кафе й ресторани' },
  ]),
  synthetic('pharmacy', 'Аптека Доброго Дня', '2026-11-20', '387.45', [
    { name: 'Ібупрофен 200мг №20', amount: '96.45', category: 'Аптека' },
    { name: 'Вітамін D3', amount: '291.00', category: 'Аптека' },
  ]),
  synthetic('epicentr-repair', 'Епіцентр', '2026-11-15', '2349.00', [
    { name: 'Фарба інтерʼєрна 10л', amount: '1899.00', category: 'Ремонт і облаштування' },
    { name: 'Валик малярний', amount: '250.00', category: 'Ремонт і облаштування' },
    { name: 'Лампа LED E27', amount: '200.00', category: 'Побутові товари' },
  ]),
  synthetic('mcdonalds', 'McDonalds', '2026-11-24', '318.00', [
    { name: 'Біг Мак меню', amount: '219.00', category: 'Кафе й ресторани' },
    { name: 'Макфлурі', amount: '99.00', category: 'Кафе й ресторани' },
  ]),
  // вагова позиція з третім знаком: 0,536 кг × 129,99 = 69,675 → 69,68 (half-up)
  synthetic('weighted-third-decimal', 'Novus', '2026-11-21', '119.68', [
    { name: 'Яблука Голден', amount: '69.675', quantity: '0.536', category: 'Продукти' },
    { name: 'Йогурт', amount: '50.00', category: 'Продукти' },
  ]),
  // сума не прочитана — беремо суму позицій і просимо перевірити
  synthetic(
    'total-missing',
    'Фора',
    '2026-11-19',
    '0',
    [
      { name: 'Гречка 1кг', amount: '64.90', category: 'Продукти' },
      { name: 'Олія соняшникова', amount: '78.10', category: 'Продукти' },
    ],
    { total: null, uncertain: ['total'], expectedTotal: '143.00' },
  ),
  // зіпсований рядок: модель не впевнена — позиція з позначкою
  synthetic('uncertain-line', 'Варус', '2026-11-18', '210.00', [
    { name: 'Ковбаса ?', amount: '160.00', category: 'Продукти', uncertain: true },
    { name: 'Пакет', amount: '50.00', category: 'Побутові товари' },
  ]),
  // книжковий: категорія не з «їжі», без ПДВ-рядків
  synthetic('bookstore', 'Книгарня Є', '2026-11-10', '640.00', [
    { name: 'Книга «Тигролови»', amount: '360.00', category: 'Книги' },
    { name: 'Блокнот', amount: '280.00', category: 'Хобі' },
  ]),
];

/** Синтетична відповідь «моделі» для запиту: назви категорій → аліаси з промпту. */
export function syntheticReply(c: SyntheticReceipt) {
  return (req: JsonCompletionRequest) => {
    const alias = (name: string | null) =>
      name
        ? (req.user
            .split('\n')
            .find((l) => l.split(' | ')[1] === name || l.split(' | ')[1]?.endsWith(`/ ${name}`))
            ?.split(' | ')[0] ?? null)
        : null;
    return JSON.stringify({
      is_receipt: true,
      merchant: c.reply.merchant,
      date: c.reply.date,
      currency: 'UAH',
      total: c.reply.total,
      fiscal_number: null,
      items: c.reply.items.map((i) => ({
        name: i.name,
        quantity: i.quantity ?? null,
        amount: i.amount,
        category_id: alias(i.category),
        uncertain: i.uncertain ?? false,
      })),
      uncertain_fields: c.reply.uncertain ?? [],
      confidence: 0.9,
    });
  };
}

/** Прогнати синтетичний набір через увесь конвеєр перевірок (фейковий провайдер, без ключа). */
export function evaluateSyntheticReceipts(
  categories: readonly Category[],
  today: LocalDate,
): Promise<ReceiptEvalReport> {
  return evaluateReceipts(
    SYNTHETIC_RECEIPTS,
    (c) => {
      const synth = SYNTHETIC_RECEIPTS.find((s) => s.id === c.id);
      const provider = createFakeAiProvider({ replies: synth ? [syntheticReply(synth)] : [] });
      return parseReceiptWithAi(
        { data: new Uint8Array([0xff, 0xd8]), mimeType: 'image/jpeg' },
        { today, baseCurrency: 'UAH', categories },
        { provider },
      );
    },
    categories,
  );
}
