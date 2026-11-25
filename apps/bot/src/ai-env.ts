// Env → AI-провайдер. Окремо від config.ts, щоб бандл Edge Function «advisor» не тягнув бота.
import {
  type AiProvider,
  OPENROUTER_DEFAULT_PARSE_MODEL,
  OPENROUTER_DEFAULT_VISION_MODEL,
  createOpenRouterProvider,
  withRetry,
} from '@crab/ai';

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
 * AI-провайдер з env: OPENROUTER_API_KEY → OpenRouter з повторами (фаза 10: експонента + jitter
 * у межах бюджету часу); без ключа — null (лише правила; голосові, чеки й порадник недоступні).
 */
export function aiFromEnv(env: Env, log?: AiEnvLog): AiProvider | null {
  const apiKey = env('OPENROUTER_API_KEY');
  if (!apiKey) return null;
  const parseModel = env('AI_PARSE_MODEL');
  const voiceModel = env('AI_VOICE_MODEL');
  const visionModel = env('AI_VISION_MODEL');
  const advisorModel = env('AI_ADVISOR_MODEL');
  const baseUrl = env('OPENROUTER_BASE_URL');
  const siteUrl = env('OPENROUTER_HTTP_REFERER') ?? env('CRAB_WEB_ORIGIN');
  const provider = createOpenRouterProvider({
    apiKey,
    ...(parseModel ? { parseModel } : {}),
    ...(voiceModel ? { voiceModel } : {}),
    ...(visionModel ? { visionModel } : {}),
    ...(advisorModel ? { advisorModel } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(siteUrl ? { siteUrl } : {}),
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

/** Моделі для ключа кешу розбору: ті самі, що підуть у провайдер. */
export function aiModelsFromEnv(env: Env): { parse: string; vision: string } {
  return {
    parse: env('AI_PARSE_MODEL') ?? OPENROUTER_DEFAULT_PARSE_MODEL,
    vision: env('AI_VISION_MODEL') ?? OPENROUTER_DEFAULT_VISION_MODEL,
  };
}
