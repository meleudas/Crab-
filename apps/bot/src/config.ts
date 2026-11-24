import { type AiProvider, createOpenAiProvider } from '@crab/ai';
import { createBot } from './bot.js';
import { createSupabaseBotBackend } from './supabase-backend.js';
import { createTelegramApi } from './telegram.js';

export type Env = (name: string) => string | undefined;

export class MissingEnvError extends Error {
  constructor(readonly variable: string) {
    super(`Не задано змінну середовища ${variable} (див. .env.example і docs/BOT.md)`);
  }
}

function required(env: Env, ...names: string[]): string {
  for (const n of names) {
    const v = env(n);
    if (v) return v;
  }
  throw new MissingEnvError(names[0] ?? '');
}

/** AI-провайдер з env: OPENAI_API_KEY → OpenAI; без ключа — null (лише правила, без голосових і чеків). */
export function aiFromEnv(env: Env): AiProvider | null {
  const apiKey = env('OPENAI_API_KEY');
  if (!apiKey) return null;
  const parseModel = env('OPENAI_PARSE_MODEL');
  const transcribeModel = env('OPENAI_TRANSCRIBE_MODEL');
  const receiptModel = env('OPENAI_RECEIPT_MODEL');
  return createOpenAiProvider({
    apiKey,
    ...(parseModel ? { parseModel } : {}),
    ...(transcribeModel ? { transcribeModel } : {}),
    ...(receiptModel ? { receiptModel } : {}),
  });
}

/**
 * Збирає бота з env (Node і Edge Function однаково). У Supabase Edge Functions
 * SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY задані платформою, а свої секрети
 * не можуть починатися з SUPABASE_, тому JWT-секрет — CRAB_JWT_SECRET (або SUPABASE_JWT_SECRET локально).
 */
export function botFromEnv(env: Env) {
  const token = required(env, 'TELEGRAM_BOT_TOKEN');
  const telegram = createTelegramApi(token);
  const backend = createSupabaseBotBackend({
    url: required(env, 'SUPABASE_URL'),
    anonKey: required(env, 'SUPABASE_ANON_KEY'),
    serviceRoleKey: required(env, 'SUPABASE_SERVICE_ROLE_KEY'),
    jwtSecret: required(env, 'CRAB_JWT_SECRET', 'SUPABASE_JWT_SECRET'),
  });
  const bot = createBot({ telegram, backend, ai: aiFromEnv(env) });
  return { bot, telegram, backend };
}

export function webhookOptionsFromEnv(env: Env) {
  const notifierSecret = env('CRAB_NOTIFIER_SECRET');
  return {
    secret: required(env, 'TELEGRAM_WEBHOOK_SECRET'),
    ...(notifierSecret ? { notifierSecret } : {}),
  };
}
