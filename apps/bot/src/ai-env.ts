// Env → AI-провайдер. Окремо від config.ts, щоб бандл Edge Function «advisor» не тягнув бота.
import { type AiProvider, createOpenAiProvider, withRetry } from '@crab/ai';

export type Env = (name: string) => string | undefined;

export class MissingEnvError extends Error {
  constructor(readonly variable: string) {
    super(`Не задано змінну середовища ${variable} (див. .env.example і docs/BOT.md)`);
  }
}

/** Куди писати повтори AI (фаза 10): структурований логер, якщо є. */
export interface AiEnvLog {
  warn(message: string, fields?: Record<string, unknown>): void;
}

/**
 * AI-провайдер з env: OPENAI_API_KEY → OpenAI з повторами (фаза 10: експонента + jitter у межах
 * бюджету часу); без ключа — null (лише правила; голосові, чеки й порадник недоступні).
 */
export function aiFromEnv(env: Env, log?: AiEnvLog): AiProvider | null {
  const apiKey = env('OPENAI_API_KEY');
  if (!apiKey) return null;
  const parseModel = env('OPENAI_PARSE_MODEL');
  const transcribeModel = env('OPENAI_TRANSCRIBE_MODEL');
  const receiptModel = env('OPENAI_RECEIPT_MODEL');
  // Фаза 9: порадник і коментар дайджесту — окрема, сильніша модель.
  const advisorModel = env('OPENAI_ADVISOR_MODEL');
  const provider = createOpenAiProvider({
    apiKey,
    ...(parseModel ? { parseModel } : {}),
    ...(transcribeModel ? { transcribeModel } : {}),
    ...(receiptModel ? { receiptModel } : {}),
    ...(advisorModel ? { advisorModel } : {}),
  });
  return withRetry(provider, {
    onRetry: (i) => {
      log?.warn('ai retry', {
        purpose: i.purpose,
        attempt: i.attempt,
        error_kind: i.error.kind,
        http_status: i.error.status ?? null,
        duration_ms: i.delayMs,
      });
    },
  });
}
