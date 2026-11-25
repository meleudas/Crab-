/**
 * Ціни OpenAI у USD (за 1M токенів або за хвилину аудіо). Лише для оцінки витрат у журналі;
 * актуальні ціни — https://openai.com/api/pricing. Невідома модель → 0 (і попередження в логах бота).
 */
const TOKEN_PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4.1': { input: 2, output: 8 },
};

const AUDIO_PER_MINUTE: Readonly<Record<string, number>> = {
  'gpt-4o-mini-transcribe': 0.003,
  'gpt-4o-transcribe': 0.006,
  'whisper-1': 0.006,
};

/** Модель у відповіді може мати суфікс дати: «gpt-4o-mini-2024-07-18» → «gpt-4o-mini». */
function baseModel(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

export function openAiCostUsd(
  model: string,
  usage: { inputTokens?: number; outputTokens?: number; audioSeconds?: number },
): number {
  const m = baseModel(model);
  const audio = AUDIO_PER_MINUTE[m];
  if (audio !== undefined) return round6(((usage.audioSeconds ?? 0) / 60) * audio);
  const price = TOKEN_PRICES[m];
  if (!price) return 0;
  return round6(
    ((usage.inputTokens ?? 0) * price.input + (usage.outputTokens ?? 0) * price.output) / 1_000_000,
  );
}

function round6(x: number): number {
  return Math.round(x * 1_000_000) / 1_000_000;
}
