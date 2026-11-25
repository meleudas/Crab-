// Supabase Edge Function «telegram-bot»: webhook Telegram + розбір черги алертів бюджетів.
// Код бота — apps/bot (той самий, що в Node); тут лише Deno-обгортка над зібраним bundle.js.
// Перед `supabase functions deploy telegram-bot` / `serve`: `pnpm --filter @crab/bot build:edge`.
// Маршрути: POST …/telegram/webhook, POST …/notify, GET …/healthz (див. docs/BOT.md).
// @ts-types="./bundle.d.ts"
import { createEdgeHandler } from './bundle.js';

Deno.serve(createEdgeHandler((name) => Deno.env.get(name)));
