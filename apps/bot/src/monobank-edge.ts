// Точка входу Supabase Edge Function «monobank» (Deno): збирається в supabase/functions/monobank/bundle.js
// командою `pnpm --filter @crab/bot build:edge`. Без node:* імпортів.
export { createMonobankEdgeHandler } from './monobank-api.js';
