import type { CrabSupabaseClient } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';

export function createBrowserClient(): CrabSupabaseClient {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are not set (see apps/web/.env.example)',
    );
  }
  return createClient(url, key, {
    auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true },
  });
}
