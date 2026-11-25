import { LIVE_TABLES, type LiveStatus, type LiveTable, type LiveUpdates } from '@crab/core';
import { REALTIME_SUBSCRIBE_STATES } from '@supabase/supabase-js';
import type { CrabSupabaseClient } from './repository.js';

let seq = 0;

/**
 * Живі оновлення через Supabase Realtime (`postgres_changes`). Один канал на household, фільтр
 * `household_id=eq.<id>` (для `households` — `id`). Realtime застосовує RLS: учасник не отримує
 * подій про особисті записи інших.
 */
export function createSupabaseLiveUpdates(client: CrabSupabaseClient): LiveUpdates {
  return {
    subscribe({ householdId, onChange, onStatus }) {
      onStatus?.('connecting');
      seq += 1;
      let channel = client.channel(`crab-live-${householdId}-${String(seq)}`);
      for (const table of LIVE_TABLES) {
        channel = channel.on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table,
            filter:
              table === 'households' ? `id=eq.${householdId}` : `household_id=eq.${householdId}`,
          },
          () => {
            onChange(table satisfies LiveTable);
          },
        );
      }
      channel.subscribe((status) => {
        // SUBSCRIBED — живі; CLOSED / CHANNEL_ERROR / TIMED_OUT — офлайн (клієнт перепідключається сам)
        const mapped: LiveStatus =
          status === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED ? 'live' : 'offline';
        onStatus?.(mapped);
      });
      return () => {
        void client.removeChannel(channel);
      };
    },
  };
}
