import type { AiParseCacheKey, AiParseCacheStore } from '@crab/ai';
import { mapPostgrestError, type CrabSupabaseClient } from '@crab/supabase';

/** Сховище кешу розбору AI в public.ai_parse_cache (RPC під RLS користувача). */
export function createSupabaseAiParseCache(client: CrabSupabaseClient): AiParseCacheStore {
  return {
    async get(key: AiParseCacheKey) {
      const { data, error } = await client.rpc('lookup_ai_parse_cache', {
        p_household_id: key.householdId,
        p_purpose: key.purpose,
        p_content_hash: key.contentHash,
        p_rules_version: key.rulesVersion,
        p_prompt_version: key.promptVersion,
        p_model: key.model,
      });
      if (error) throw mapPostgrestError(error);
      return data === null ? { found: false } : { found: true, value: data };
    },
    async set(key: AiParseCacheKey, result: unknown, ttlMs: number) {
      const { error } = await client.rpc('store_ai_parse_cache', {
        p_household_id: key.householdId,
        p_purpose: key.purpose,
        p_content_hash: key.contentHash,
        p_rules_version: key.rulesVersion,
        p_prompt_version: key.promptVersion,
        p_model: key.model,
        p_result: result as never,
        p_ttl_sec: Math.max(60, Math.ceil(ttlMs / 1000)),
      });
      if (error) throw mapPostgrestError(error);
    },
  };
}
