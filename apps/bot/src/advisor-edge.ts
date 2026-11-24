// Точка входу Supabase Edge Function «advisor» (Deno): збирається в supabase/functions/advisor/bundle.js
// командою `pnpm --filter @crab/bot build:edge`. Без node:* імпортів.
export { createAdvisorEdgeHandler } from './advisor-api.js';
