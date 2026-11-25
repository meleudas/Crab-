// Eval чеків: `pnpm --filter @crab/ai eval:receipts [тека]`.
// Без теки — синтетичний набір (перевірка конвеєра, без ключа).
// З текою — реальні фото: <тека>/expected.json = [{ "file": "atb.jpg", "merchant": "АТБ",
//   "date": "2026-11-24", "total": "245.52", "items": [{ "name": "Молоко", "category": "Продукти" }] }]
// (категорії — назви зі стандартного дерева; items можна не вказувати). Потрібен OPENROUTER_API_KEY.
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { OPENROUTER_DEFAULT_VISION_MODEL, createOpenRouterProvider } from '../openrouter.js';
import { parseReceiptWithAi } from '../receipt-parser.js';
import { evalFixture } from './fixture.js';
import {
  type ReceiptEvalCase,
  type ReceiptEvalReport,
  type ReceiptExpectation,
  evaluateReceipts,
  evaluateSyntheticReceipts,
} from './receipts.js';

/** Ціль SPEC M4: ≥ 80% чеків без ручних правок суми й дати. */
const TARGET = 0.8;
const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function print(title: string, r: ReceiptEvalReport): void {
  console.log(
    `\n${title}: ${String(r.correct)}/${String(r.total)} = ${(r.accuracy * 100).toFixed(1)}%`,
  );
  console.log(
    Object.entries(r.fieldAccuracy)
      .map(([f, v]) => `${f} ${(v * 100).toFixed(0)}%`)
      .join(' · '),
  );
  for (const c of r.cases.filter((x) => !x.ok)) console.log(`  ✗ ${c.id} → ${c.wrong.join(', ')}`);
}

const { categories, today } = evalFixture();
const dir = process.argv[2];
let report: ReceiptEvalReport;
if (!dir) {
  report = await evaluateSyntheticReceipts(categories, today);
  print('Синтетичні чеки (конвеєр перевірок, без AI)', report);
  console.log(
    '\nДля справжньої точності: pnpm --filter @crab/ai eval:receipts <тека з фото і expected.json>',
  );
} else {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) {
    console.error('Потрібен OPENROUTER_API_KEY (у .env або середовищі).');
    process.exit(2);
  }
  const provider = createOpenRouterProvider({
    apiKey: key,
    ...(process.env.AI_VISION_MODEL ? { visionModel: process.env.AI_VISION_MODEL } : {}),
  });
  const expected = JSON.parse(
    await readFile(join(dir, 'expected.json'), 'utf8'),
  ) as (ReceiptExpectation & {
    file: string;
  })[];
  const cases: ReceiptEvalCase[] = expected.map((e) => ({ id: e.file, expected: e }));
  report = await evaluateReceipts(
    cases,
    async (c) =>
      parseReceiptWithAi(
        {
          data: new Uint8Array(await readFile(join(dir, c.id))),
          mimeType: MIME[extname(c.id).toLowerCase()] ?? 'image/jpeg',
        },
        {
          today: new Date().toISOString().slice(0, 10) as typeof today,
          baseCurrency: 'UAH',
          categories,
        },
        { provider },
      ),
    categories,
  );
  print(`Реальні фото (${process.env.AI_VISION_MODEL ?? OPENROUTER_DEFAULT_VISION_MODEL})`, report);
}
const failed = report.accuracy < TARGET;
console.log(
  failed
    ? `\n❌ Нижче цілі ${String(TARGET * 100)}%`
    : `\n✅ Ціль ${String(TARGET * 100)}% досягнуто`,
);
process.exitCode = failed ? 1 : 0;
