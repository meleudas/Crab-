// Env → AI-провайдер. Окремо від config.ts, щоб бандл Edge Function «advisor» не тягнув бота.
import { type AiProvider, createOpenAiProvider } from '@crab/ai';

export type Env = (name: string) => string | undefined;

export class MissingEnvError extends Error {
  constructor(readonly variable: string) {
    super(`Не задано змінну середовища ${variable} (див. .env.example і docs/BOT.md)`);
  }
}

export function aiFromEnv(env: Env): AiProvider | null {
  const apiKey = env('OPENAI_API_KEY');
  if (!apiKey) return null;
  const parseModel = env('OPENAI_PARSE_MODEL');
  const transcribeModel = env('OPENAI_TRANSCRIBE_MODEL');
  const receiptModel = env('OPENAI_RECEIPT_MODEL');
  // Фаза 9: порадник і коментар дайджесту — окрема, сильніша модель.
  const advisorModel = env('OPENAI_ADVISOR_MODEL');
  return createOpenAiProvider({
    apiKey,
    ...(parseModel ? { parseModel } : {}),
    ...(transcribeModel ? { transcribeModel } : {}),
    ...(receiptModel ? { receiptModel } : {}),
    ...(advisorModel ? { advisorModel } : {}),
  });
}
