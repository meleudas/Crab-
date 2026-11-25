import type { AdvisorTurn } from '@crab/ai';
import type { CrabSupabaseClient } from '@crab/supabase';
import { type ReactNode, createContext, useContext } from 'react';

/**
 * Фаза 9: веб-порадник. Питання йде в Edge Function «advisor» з JWT користувача (ключ OpenRouter —
 * лише на сервері); історію, дії й підтвердження веб читає й пише сам через сервіси ядра (RLS).
 */
export interface AdvisorClient {
  ask(householdId: string, question: string): Promise<AdvisorTurn>;
}

export class AdvisorUnavailableError extends Error {
  constructor(readonly status: number | null) {
    super(`advisor unavailable (${String(status)})`);
    this.name = 'AdvisorUnavailableError';
  }
}

/** Фаза 10: ліміт частоти household (429 від Edge Function) — показуємо, коли можна знову. */
export class AdvisorRateLimitedError extends Error {
  constructor(readonly retryAfterSec: number) {
    super(`advisor rate limited (${String(retryAfterSec)}s)`);
    this.name = 'AdvisorRateLimitedError';
  }
}

export function createSupabaseAdvisorClient(client: CrabSupabaseClient): AdvisorClient {
  return {
    async ask(householdId, question) {
      const res = await client.functions.invoke<AdvisorTurn>('advisor', {
        body: { householdId, question },
      });
      const data = res.data;
      const error: unknown = res.error;
      if (error || !data) {
        const ctx: unknown = (error as { context?: unknown } | null)?.context;
        const status = ctx instanceof Response ? ctx.status : null;
        if (ctx instanceof Response && status === 429) {
          const wait = Number(ctx.headers.get('retry-after'));
          throw new AdvisorRateLimitedError(Number.isFinite(wait) && wait > 0 ? wait : 60);
        }
        throw new AdvisorUnavailableError(status);
      }
      return data;
    },
  };
}

const AdvisorContext = createContext<AdvisorClient | null>(null);

export function AdvisorProvider({
  client,
  children,
}: {
  client: AdvisorClient;
  children: ReactNode;
}) {
  return <AdvisorContext.Provider value={client}>{children}</AdvisorContext.Provider>;
}

export function useAdvisorClient(): AdvisorClient | null {
  return useContext(AdvisorContext);
}
