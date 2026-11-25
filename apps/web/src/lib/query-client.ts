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
export const QUERY_CACHE_STORAGE_KEY = 'crab.query-cache.v1';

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
  /** localStorage у браузері; у тестах не передаємо — кеш не пишеться на диск. */
  readonly persist?: Storage | null;
  readonly retry?: number | false;
  readonly staleTime?: number;
  readonly gcTime?: number;
}

interface PersistedCache {
  readonly v: 1;
  readonly queries: readonly {
    readonly queryKey: QueryKey;
    readonly dataUpdatedAt: number;
    readonly data: unknown;
  }[];
}

function isPersistedCache(value: unknown): value is PersistedCache {
  if (!value || typeof value !== 'object') return false;
  const rec = value as { v?: unknown; queries?: unknown };
  if (rec.v !== 1 || !Array.isArray(rec.queries)) return false;
  return rec.queries.every((q) => {
    if (!q || typeof q !== 'object') return false;
    const row = q as { queryKey?: unknown; data?: unknown; dataUpdatedAt?: unknown };
    return Array.isArray(row.queryKey) && typeof row.dataUpdatedAt === 'number';
  });
}

export function persistQueryClient(client: QueryClient, storage: Storage): () => void {
  try {
    const raw = storage.getItem(QUERY_CACHE_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (!isPersistedCache(parsed)) throw new Error('bad cache');
      for (const q of parsed.queries) {
        if (!shouldPersistQuery(q.queryKey)) continue;
        client.setQueryData(q.queryKey, decodeQueryData(q.data));
      }
    }
  } catch {
    storage.removeItem(QUERY_CACHE_STORAGE_KEY);
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    timer = null;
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
        JSON.stringify({ v: 1, queries } satisfies PersistedCache),
      );
    } catch {
      // квота сховища — ігноруємо, живий кеш у памʼяті лишається
    }
  };
  const schedule = () => {
    timer ??= setTimeout(save, 250);
  };
  const unsub = client.getQueryCache().subscribe(schedule);
  return () => {
    unsub();
    if (timer) clearTimeout(timer);
    save();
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
  if (options.persist) persistQueryClient(client, options.persist);
  return client;
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}
