// Supabase Edge Function «monobank»: підключення особистого API монобанку, вебхук і імпорт історії.
// Код — apps/bot/src/monobank-api.ts; тут лише Deno-обгортка над зібраним bundle.js.
// Перед `supabase functions deploy monobank --no-verify-jwt`: `pnpm --filter @crab/bot build:edge`.
// JWT перевіряється в коді (вебхук моно і pg_cron приходять без JWT користувача).
// Секрети: MONOBANK_CRON_SECRET (той самий, що crab_monobank_cron_secret у Vault), CRAB_WEB_ORIGIN.
// @ts-types="./bundle.d.ts"
import { createMonobankEdgeHandler } from './bundle.js';

Deno.serve(createMonobankEdgeHandler((name) => Deno.env.get(name)));
