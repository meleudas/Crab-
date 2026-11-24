import type { LiveStatus, LiveTable, LiveUpdates } from '@crab/core';
import { type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, createContext, useContext, useEffect, useState } from 'react';
import { householdsKey } from './household';
import { keys } from './queries';

const LiveContext = createContext<LiveUpdates | null>(null);

/** Джерело живих оновлень: Supabase Realtime у застосунку, in-memory емітер у тестах. */
export function LiveUpdatesProvider({
  live,
  children,
}: {
  live: LiveUpdates;
  children: ReactNode;
}) {
  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

const MONEY = (hid: string): QueryKey[] => [
  keys.transactions(hid),
  keys.transfers(hid),
  keys.summary(hid),
  keys.accounts(hid),
  keys.netWorth(hid),
  keys.budgets(hid),
  keys.receipts(hid),
  keys.goals(hid),
  keys.recurring(hid),
  keys.analytics(hid),
];

/** Які списки оновити після зміни в таблиці. */
export const LIVE_KEYS: Record<LiveTable, (hid: string) => QueryKey[]> = {
  transactions: MONEY,
  transfers: MONEY,
  accounts: MONEY,
  categories: (hid) => [
    keys.categories(hid),
    keys.transactions(hid),
    keys.summary(hid),
    keys.budgets(hid),
    keys.recurring(hid),
    keys.analytics(hid),
  ],
  budgets: (hid) => [keys.budgets(hid)],
  budget_limits: (hid) => [keys.budgets(hid)],
  goals: (hid) => [keys.goals(hid)],
  goal_contributions: (hid) => [keys.goals(hid)],
  recurring_payments: (hid) => [keys.recurring(hid), keys.budgets(hid)],
  recurring_occurrences: (hid) => [keys.recurring(hid), keys.budgets(hid)],
  receipts: (hid) => [keys.receipts(hid), keys.transactions(hid)],
  profiles: (hid) => [keys.members(hid), keys.transactions(hid), keys.analytics(hid)],
  households: (hid) => [householdsKey, ...MONEY(hid)],
};

/** Пачка змін за `delayMs` → одна інвалідація кожного ключа (масовий імпорт не «смикає» UI). */
export function createLiveInvalidator(queryClient: QueryClient, hid: string, delayMs = 250) {
  const pending = new Set<LiveTable>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const seen = new Set<string>();
    const queryKeys: QueryKey[] = [];
    for (const table of pending)
      for (const k of LIVE_KEYS[table](hid)) {
        const id = JSON.stringify(k);
        if (!seen.has(id)) {
          seen.add(id);
          queryKeys.push(k);
        }
      }
    pending.clear();
    for (const queryKey of queryKeys) void queryClient.invalidateQueries({ queryKey });
  };
  return {
    push(table: LiveTable) {
      pending.add(table);
      timer ??= setTimeout(flush, delayMs);
    },
    dispose() {
      if (timer) clearTimeout(timer);
      pending.clear();
    },
  };
}

/** Підписка на зміни поточного household; повертає статус для індикатора «наживо». */
export function useLiveUpdates(hid: string | undefined, delayMs = 250): LiveStatus | null {
  const live = useContext(LiveContext);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<LiveStatus | null>(null);
  useEffect(() => {
    if (!live || !hid) return undefined;
    const invalidator = createLiveInvalidator(queryClient, hid, delayMs);
    const unsubscribe = live.subscribe({
      householdId: hid,
      onChange: (table) => {
        invalidator.push(table);
      },
      onStatus: setStatus,
    });
    return () => {
      unsubscribe();
      invalidator.dispose();
      setStatus(null);
    };
  }, [live, hid, queryClient, delayMs]);
  return live ? status : null;
}
