/**
 * Запасні ціни у USD (за 1M токенів або за хвилину аудіо), якщо OpenRouter не повернув `usage.cost`.
 * Ключі — id моделей OpenRouter (`openai/gpt-4o-mini`) і короткі імена без префікса.
 * Актуальні ціни: https://openrouter.ai/models. Невідома модель → 0.
 */
const TOKEN_PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  'upstage/solar-mini-4-5': { input: 0.01, output: 0.04 },
  'mistralai/mistral-nemo': { input: 0.029, output: 0.03 },
  'google/gemma-3-12b-it': { input: 0.05, output: 0.15 },
  'qwen/qwen3.7-flash': { input: 0.03, output: 0.13 },
  'openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'openai/gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'openai/gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'openai/gpt-4o': { input: 2.5, output: 10 },
  'gpt-4o': { input: 2.5, output: 10 },
  'openai/gpt-4.1': { input: 2, output: 8 },
  'gpt-4.1': { input: 2, output: 8 },
  'google/gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'google/gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
};

const AUDIO_PER_MINUTE: Readonly<Record<string, number>> = {
  'openai/gpt-4o-mini-transcribe': 0.003,
  'gpt-4o-mini-transcribe': 0.003,
  'openai/gpt-4o-transcribe': 0.006,
  'gpt-4o-transcribe': 0.006,
  'openai/whisper-large-v3': 0.006,
  'whisper-1': 0.006,
};

/** Модель у відповіді може мати суфікс дати: «openai/gpt-4o-mini-2024-07-18». */
function baseModel(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

function lookup<T>(model: string, table: Readonly<Record<string, T>>): T | undefined {
  const m = baseModel(model);
  return table[m] ?? table[m.replace(/^[^/]+\//, '')];
}

function round6(x: number): number {
  return Math.round(x * 1_000_000) / 1_000_000;
}

/**
 * Оцінка вартості: спершу `usage.costUsd` від OpenRouter, інакше запасна таблиця.
 * Аудіо в таблиці — лише для старих STT-моделей (за хвилину); multimodal-голос
 * рахується за токенами або за `cost` відповіді.
 */
export function estimateAiCostUsd(
  model: string,
  usage: { inputTokens?: number; outputTokens?: number; audioSeconds?: number; costUsd?: number },
): number {
  if (typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd) && usage.costUsd >= 0) {
    return round6(usage.costUsd);
  }
  const audio = lookup(model, AUDIO_PER_MINUTE);
  if (
    audio !== undefined &&
    (usage.audioSeconds ?? 0) > 0 &&
    !(usage.inputTokens || usage.outputTokens)
  ) {
    return round6(((usage.audioSeconds ?? 0) / 60) * audio);
  }
  const price = lookup(model, TOKEN_PRICES);
  if (!price) return 0;
  return round6(
    ((usage.inputTokens ?? 0) * price.input + (usage.outputTokens ?? 0) * price.output) / 1_000_000,
  );
}

/** Сумісний аліас старої назви. */
export const openAiCostUsd = estimateAiCostUsd;
