// Supabase Edge Function «advisor»: веб-чат AI-порадника (фаза 9).
// Код — apps/bot/src/advisor-api.ts; тут лише Deno-обгортка над зібраним bundle.js.
// Перед `supabase functions deploy advisor` / `serve`: `pnpm --filter @crab/bot build:edge`.
// POST { householdId, question } з Authorization: Bearer <JWT користувача> → хід розмови (JSON).
// Секрети: OPENAI_API_KEY, OPENAI_ADVISOR_MODEL (необовʼязково), CRAB_WEB_ORIGIN (CORS).
// @ts-types="./bundle.d.ts"
import { createAdvisorEdgeHandler } from './bundle.js';

Deno.serve(createAdvisorEdgeHandler((name) => Deno.env.get(name)));
