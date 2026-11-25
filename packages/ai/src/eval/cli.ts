// Eval парсера: `pnpm --filter @crab/ai eval` — правила (без ключа) і AI (якщо є OPENAI_API_KEY).
import { createOpenAiProvider } from '../openai.js';
import { parseEntryWithAi } from '../entry-parser.js';
import type { AiProvider } from '../provider.js';
import { EVAL_HOLDOUT, EVAL_PHRASES, type EvalPhrase } from './phrases.js';
import { type EvalReport, evaluateParser } from './run.js';

const TARGET = 0.85;

function print(title: string, r: EvalReport): void {
  console.log(
    `\n${title}: ${String(r.correct)}/${String(r.total)} = ${(r.accuracy * 100).toFixed(1)}%`,
  );
  console.log(
    Object.entries(r.fieldAccuracy)
      .map(([f, v]) => `${f} ${(v * 100).toFixed(0)}%`)
      .join(' · '),
  );
  for (const c of r.cases.filter((x) => !x.ok))
    console.log(`  ✗ ${c.text} → ${c.wrong.join(', ')} [${c.parser}]`);
}

async function run(provider: AiProvider | null, set: readonly EvalPhrase[]): Promise<EvalReport> {
  return evaluateParser(
    (text, f) => parseEntryWithAi(text, { ...f, baseCurrency: 'UAH' }, { provider }),
    set,
  );
}

const rules = await run(null, EVAL_PHRASES);
print('Правила (fallback, без AI) — основний набір', rules);
print('Правила — відкладений набір (довідково)', await run(null, EVAL_HOLDOUT));
let failed = rules.accuracy < TARGET;
const key = process.env.OPENAI_API_KEY;
if (key) {
  const provider = createOpenAiProvider({
    apiKey: key,
    ...(process.env.OPENAI_PARSE_MODEL ? { parseModel: process.env.OPENAI_PARSE_MODEL } : {}),
  });
  const model = process.env.OPENAI_PARSE_MODEL ?? 'gpt-4o-mini';
  const ai = await run(provider, EVAL_PHRASES);
  print(`AI (${model}) — основний набір`, ai);
  const holdout = await run(provider, EVAL_HOLDOUT);
  print(`AI (${model}) — відкладений набір`, holdout);
  failed ||= ai.accuracy < TARGET || holdout.accuracy < TARGET;
} else {
  console.log('\nOPENAI_API_KEY не задано — AI-частину eval пропущено.');
}
console.log(
  failed
    ? `\n❌ Нижче цілі ${String(TARGET * 100)}%`
    : `\n✅ Ціль ${String(TARGET * 100)}% досягнуто`,
);
process.exitCode = failed ? 1 : 0;
