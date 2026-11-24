// Точка входу для Supabase Edge Function (Deno): збирається в supabase/functions/telegram-bot/bundle.js
// командою `pnpm --filter @crab/bot build:edge` (див. docs/BOT.md). Без node:* імпортів.
import { type Env, MissingEnvError, botFromEnv, webhookOptionsFromEnv } from './config.js';
import { createRequestHandler } from './webhook.js';

export function createEdgeHandler(env: Env): (req: Request) => Promise<Response> {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  return async (req) => {
    if (!handler) {
      try {
        const { bot, logger } = botFromEnv(env);
        handler = createRequestHandler(bot, webhookOptionsFromEnv(env, logger));
      } catch (error) {
        if (error instanceof MissingEnvError) {
          console.error(error.message);
          return new Response(`misconfigured: ${error.variable}`, { status: 500 });
        }
        throw error;
      }
    }
    return handler(req);
  };
}
