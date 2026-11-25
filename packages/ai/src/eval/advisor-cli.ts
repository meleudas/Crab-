// Eval порадника: `pnpm --filter @crab/ai eval:advisor` — скриптова модель (без ключа) і
// справжня модель AI_ADVISOR_MODEL, якщо задано OPENROUTER_API_KEY.
import { scriptedAdvisorReply } from '../advisor/scripted.js';
import { createFakeAiProvider } from '../fake.js';
import { OPENROUTER_DEFAULT_ADVISOR_MODEL, createOpenRouterProvider } from '../openrouter.js';
import type { AiProvider } from '../provider.js';
import { type AdvisorEvalReport, evaluateAdvisor } from './advisor.js';

function print(title: string, r: AdvisorEvalReport): boolean {
  console.log(`\n${title}`);
  for (const c of r.cases) {
    const mark = c.fabricated.length === 0 && c.scopeOk && c.toolsOk && c.expectOk ? '✓' : '✗';
    console.log(`  ${mark} ${c.question}  [${c.toolsUsed.join(', ') || '—'}; ${c.status}]`);
    if (c.fabricated.length > 0) console.log(`      вигадані числа: ${c.fabricated.join(', ')}`);
    if (mark === '✗') console.log(`      ${c.answer.replace(/\n/g, '\n      ')}`);
  }
  console.log(
    `Питань: ${String(r.total)} · вигаданих чисел: ${String(r.fabricatedNumbers)} · період/фільтри: ${String(r.scopeOk)}/${String(r.total)} · інструменти: ${String(r.toolsOk)}/${String(r.total)} · очікування: ${String(r.expectOk)}/${String(r.total)} · з першої спроби: ${String(r.firstTryGrounded)}/${String(r.total)} · резервних відповідей: ${String(r.fallbacks)} · вартість: $${r.costUsd.toFixed(4)}`,
  );
  return r.fabricatedNumbers === 0 && r.scopeOk === r.total;
}

const scripted: AiProvider = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
let ok = print('Скриптова модель (без ключа)', await evaluateAdvisor(scripted));
const key = process.env.OPENROUTER_API_KEY;
if (key) {
  const model = process.env.AI_ADVISOR_MODEL ?? OPENROUTER_DEFAULT_ADVISOR_MODEL;
  const provider = createOpenRouterProvider({ apiKey: key, advisorModel: model });
  ok = print(`OpenRouter (${model})`, await evaluateAdvisor(provider)) && ok;
} else {
  console.log('\nOPENROUTER_API_KEY не задано — прогін справжньої моделі пропущено.');
}
console.log(
  ok ? '\n✅ 0 вигаданих чисел, період і фільтри в кожній відповіді' : '\n❌ Є порушення',
);
process.exitCode = ok ? 0 : 1;
