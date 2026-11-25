import { isMoney, moneyFromJSON, moneyToJSON, type MoneyJson } from '@crab/core';
import { QueryClient, type QueryKey } from '@tanstack/react-query';

/** staleTime за префіксом ключа: довідники довше (їх оновлює Realtime), гроші — коротше. */
export const QUERY_STALE_TIME = {
  households: 5 * 60_000,
  categories: 5 * 60_000,
  categoryRules: 5 * 60_000,
  members: 5 * 60_000,
  accounts: 60_000,
  netWorth: 60_000,
  transactions: 30_000,
  transfers: 30_000,
  summary: 30_000,
  budgets: 60_000,
  receipts: 60_000,
  receiptImage: 4 * 60_000,
  goals: 60_000,
  recurring: 60_000,
  analytics: 60_000,
  aiUsage: 15_000,
  telegram: 60_000,
  memberSettings: 60_000,
  advisor: 15_000,
} as const;

export const DEFAULT_STALE_TIME = 30_000;
export const PERSIST_GC_TIME = 24 * 60 * 60_000;
/**
 * v2: знімок кешу привʼязаний до user id. v1 (без власника) більше не читаємо й видаляємо —
 * інакше після входу іншим акаунтом у тому ж браузері показувались дані попереднього.
 */
export const QUERY_CACHE_STORAGE_KEY = 'crab.query-cache.v2';
export const LEGACY_QUERY_CACHE_KEYS = ['crab.query-cache.v1'] as const;

const BIGINT_TAG = '$crab:bigint';
const MONEY_TAG = '$crab:money';

/** JSON-безпечний знімок кешу: bigint і Money (amount: bigint) інакше падають у stringify. */
export function encodeQueryData(value: unknown): unknown {
  if (typeof value === 'bigint') return { [BIGINT_TAG]: value.toString() };
  if (isMoney(value)) return { [MONEY_TAG]: moneyToJSON(value) };
  if (Array.isArray(value)) return value.map(encodeQueryData);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = encodeQueryData(v);
    return out;
  }
  return value;
}

export function decodeQueryData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeQueryData);
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length === 1 && typeof rec[BIGINT_TAG] === 'string') return BigInt(rec[BIGINT_TAG]);
    if (keys.length === 1 && rec[MONEY_TAG] && typeof rec[MONEY_TAG] === 'object')
      return moneyFromJSON(rec[MONEY_TAG] as MoneyJson);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) out[k] = decodeQueryData(v);
    return out;
  }
  return value;
}

/** Підписані URL чеків короткоживучі — у localStorage їх не кладемо. */
export function shouldPersistQuery(queryKey: QueryKey): boolean {
  return queryKey[0] !== 'receiptImage';
}

export function applyQueryDefaults(client: QueryClient): void {
  for (const [name, staleTime] of Object.entries(QUERY_STALE_TIME))
    client.setQueryDefaults([name], { staleTime });
}

export interface AppQueryClientOptions {
  /** Persist-режим (довший gcTime). Саме сховище підключає {@link createUserQueryCache}. */
  readonly persist?: boolean;
  readonly retry?: number | false;
  readonly staleTime?: number;
  readonly gcTime?: number;
}

interface PersistedQuery {
  readonly queryKey: QueryKey;
  readonly dataUpdatedAt: number;
  readonly data: unknown;
}

interface PersistedCache {
  readonly v: 2;
  readonly userId: string;
  readonly queries: readonly PersistedQuery[];
}

function isPersistedCache(value: unknown): value is PersistedCache {
  if (!value || typeof value !== 'object') return false;
  const rec = value as { v?: unknown; userId?: unknown; queries?: unknown };
  if (rec.v !== 2 || typeof rec.userId !== 'string' || !Array.isArray(rec.queries)) return false;
  return rec.queries.every((q) => {
    if (!q || typeof q !== 'object') return false;
    const row = q as { queryKey?: unknown; data?: unknown; dataUpdatedAt?: unknown };
    return Array.isArray(row.queryKey) && typeof row.dataUpdatedAt === 'number';
  });
}

function safeRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // приватний режим / недоступне сховище
  }
}

/** Скинути збережений кеш повністю (вихід, зміна користувача). */
export function clearPersistedQueryCache(storage: Storage): void {
  safeRemove(storage, QUERY_CACHE_STORAGE_KEY);
  for (const key of LEGACY_QUERY_CACHE_KEYS) safeRemove(storage, key);
}

/** Відновити кеш лише якщо знімок належить саме цьому користувачу; інакше — видалити. */
export function restoreQueryCache(client: QueryClient, storage: Storage, userId: string): number {
  for (const key of LEGACY_QUERY_CACHE_KEYS) safeRemove(storage, key);
  let restored = 0;
  try {
    const raw = storage.getItem(QUERY_CACHE_STORAGE_KEY);
    if (!raw) return 0;
    const parsed: unknown = JSON.parse(raw);
    if (!isPersistedCache(parsed) || parsed.userId !== userId) {
      safeRemove(storage, QUERY_CACHE_STORAGE_KEY);
      return 0;
    }
    for (const q of parsed.queries) {
      if (!shouldPersistQuery(q.queryKey)) continue;
      // Справжній час отримання — щоб застарілі записи перезапитувались, а не жили як «свіжі».
      client.setQueryData(q.queryKey, decodeQueryData(q.data), { updatedAt: q.dataUpdatedAt });
      restored++;
    }
  } catch {
    safeRemove(storage, QUERY_CACHE_STORAGE_KEY);
  }
  return restored;
}

/** Писати кеш у сховище з позначкою власника. Повертає зупинку (з фінальним збереженням). */
export function persistQueryClient(
  client: QueryClient,
  storage: Storage,
  userId: string,
): (flush?: boolean) => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const save = () => {
    timer = null;
    if (stopped) return;
    const queries = client
      .getQueryCache()
      .getAll()
      .filter(
        (q) =>
          q.state.status === 'success' &&
          q.state.data !== undefined &&
          shouldPersistQuery(q.queryKey),
      )
      .map((q) => ({
        queryKey: q.queryKey,
        dataUpdatedAt: q.state.dataUpdatedAt,
        data: encodeQueryData(q.state.data),
      }));
    try {
      storage.setItem(
        QUERY_CACHE_STORAGE_KEY,
        JSON.stringify({ v: 2, userId, queries } satisfies PersistedCache),
      );
    } catch {
      // квота сховища — ігноруємо, живий кеш у памʼяті лишається
    }
  };
  const schedule = () => {
    timer ??= setTimeout(save, 250);
  };
  const unsub = client.getQueryCache().subscribe(schedule);
  return (flush = true) => {
    unsub();
    if (timer) clearTimeout(timer);
    if (flush) save();
    stopped = true;
  };
}

/**
 * Кеш запитів, привʼязаний до користувача. `bind(userId)` при зміні користувача (вхід іншим
 * акаунтом, вихід, сесія з іншої вкладки) зупиняє запис, скасовує запити, чистить памʼять і
 * сховище попереднього, і лише тоді відновлює знімок нового (якщо він саме його).
 */
export interface UserQueryCache {
  bind(userId: string | null): void;
  readonly userId: string | null | undefined;
}

export function createUserQueryCache(client: QueryClient, storage: Storage | null): UserQueryCache {
  let current: string | null | undefined = undefined;
  let stop: ((flush?: boolean) => void) | null = null;
  return {
    get userId() {
      return current;
    },
    bind(userId) {
      if (userId === current) return;
      const previous = current;
      current = userId;
      if (stop) {
        // Без фінального збереження: дані попереднього користувача на диск більше не пишемо.
        const s = stop;
        stop = null;
        s(false);
      }
      void client.cancelQueries();
      client.clear();
      if (!storage) return;
      // Перший bind після завантаження (previous === undefined) — знімок ще може бути цього ж
      // користувача, restoreQueryCache перевірить власника. Вихід або зміна — стерти все.
      if (userId === null || (previous !== undefined && previous !== null)) {
        clearPersistedQueryCache(storage);
      }
      if (userId === null) return;
      restoreQueryCache(client, storage, userId);
      stop = persistQueryClient(client, storage, userId);
    },
  };
}

/** Спільна фабрика: прод з persist + staleTime на ресурс; тести — без persist. */
export function createAppQueryClient(options: AppQueryClientOptions = {}): QueryClient {
  const gcTime = options.gcTime ?? (options.persist ? PERSIST_GC_TIME : undefined);
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: options.staleTime ?? DEFAULT_STALE_TIME,
        retry: options.retry ?? 1,
        ...(gcTime !== undefined ? { gcTime } : {}),
      },
    },
  });
  applyQueryDefaults(client);
  return client;
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}
