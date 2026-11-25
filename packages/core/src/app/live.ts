/**
 * Живі оновлення (фаза 8, SPEC §13): порт підписки на зміни household. Реалізація для Supabase —
 * Realtime `postgres_changes` (з урахуванням RLS), для тестів — in-memory емітер.
 */

/** Таблиці публікації `supabase_realtime` (міграція фази 8). */
export const LIVE_TABLES = [
  'transactions',
  'transfers',
  'accounts',
  'categories',
  'budgets',
  'budget_limits',
  'goals',
  'goal_contributions',
  'recurring_payments',
  'recurring_occurrences',
  'receipts',
  'profiles',
  'households',
] as const;

export type LiveTable = (typeof LIVE_TABLES)[number];

/** connecting — підключаємось; live — підписка активна; offline — помилка/немає звʼязку. */
export type LiveStatus = 'connecting' | 'live' | 'offline';

export interface LiveSubscription {
  householdId: string;
  /** Викликається на кожну зміну рядка, видимого користувачеві. */
  onChange: (table: LiveTable) => void;
  onStatus?: (status: LiveStatus) => void;
}

export interface LiveUpdates {
  /** Повертає функцію відписки. */
  subscribe(subscription: LiveSubscription): () => void;
}

export interface MemoryLiveUpdates extends LiveUpdates {
  /** Імітувати зміну в таблиці household (для тестів і демо). */
  emit(householdId: string, table: LiveTable): void;
  readonly subscribers: number;
}

export function createMemoryLiveUpdates(): MemoryLiveUpdates {
  const subs = new Set<LiveSubscription>();
  return {
    subscribe(subscription) {
      subs.add(subscription);
      subscription.onStatus?.('live');
      return () => {
        subs.delete(subscription);
      };
    },
    emit(householdId, table) {
      for (const s of [...subs]) if (s.householdId === householdId) s.onChange(table);
    },
    get subscribers() {
      return subs.size;
    },
  };
}
