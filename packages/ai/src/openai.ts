/**
 * Сумісний реекспорт: історична назва файлу `openai.ts`.
 * Новий код має імпортувати з `openrouter.ts`.
 */
export {
  OPENAI_DEFAULT_ADVISOR_MODEL,
  OPENAI_DEFAULT_PARSE_MODEL,
  OPENAI_DEFAULT_RECEIPT_MODEL,
  OPENAI_DEFAULT_TRANSCRIBE_MODEL,
  OPENROUTER_APP_TITLE,
  OPENROUTER_DEFAULT_ADVISOR_MODEL,
  OPENROUTER_DEFAULT_BASE_URL,
  OPENROUTER_DEFAULT_PARSE_MODEL,
  OPENROUTER_DEFAULT_SITE_URL,
  OPENROUTER_DEFAULT_VISION_MODEL,
  OPENROUTER_DEFAULT_VOICE_MODEL,
  type OpenAiConfig,
  type OpenRouterConfig,
  audioFormat,
  createOpenAiProvider,
  createOpenRouterProvider,
  extractJsonText,
  retryAfterMs,
  toBase64,
  usageFromResponse,
} from './openrouter.js';
