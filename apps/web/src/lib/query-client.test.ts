import { money } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { keys } from './queries';
import {
  QUERY_CACHE_STORAGE_KEY,
  QUERY_STALE_TIME,
  createAppQueryClient,
  createUserQueryCache,
  decodeQueryData,
  encodeQueryData,
  shouldPersistQuery,
} from './query-client';

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

describe('query cache codec', () => {
  it('зберігає Money і bigint після JSON.round-trip', () => {
    const value = { total: money(6550n, 'UAH'), count: 3n, list: [money(-1n, 'USD')] };
    const round = decodeQueryData(JSON.parse(JSON.stringify(encodeQueryData(value))));
    expect(round).toEqual(value);
  });

  it('не персистить підписані посилання на фото чеків', () => {
    expect(shouldPersistQuery(['receiptImage', 'path/a.jpg'])).toBe(false);
    expect(shouldPersistQuery(keys.accounts('h1'))).toBe(true);
  });
});

describe('createAppQueryClient', () => {
  it('ставить staleTime за типом ресурсу', () => {
    const client = createAppQueryClient({ retry: false });
    expect(client.getQueryDefaults(['categories']).staleTime).toBe(QUERY_STALE_TIME.categories);
    expect(client.getQueryDefaults(['transactions']).staleTime).toBe(QUERY_STALE_TIME.transactions);
    expect(client.getQueryDefaults(['aiUsage']).staleTime).toBe(QUERY_STALE_TIME.aiUsage);
  });

  it('відновлює дані після reload того ж користувача і не повторює fetch, поки запис свіжий', async () => {
    const storage = new MemoryStorage();
    const first = createAppQueryClient({ persist: true, retry: false });
    createUserQueryCache(first, storage).bind('user-a');
    first.setQueryData(keys.categories('h1'), [{ id: 'c1', name: 'Їжа' }]);
    await new Promise((r) => setTimeout(r, 300));
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeTruthy();

    const second = createAppQueryClient({ persist: true, retry: false });
    createUserQueryCache(second, storage).bind('user-a');
    expect(second.getQueryData(keys.categories('h1'))).toEqual([{ id: 'c1', name: 'Їжа' }]);
    expect(second.getQueryState(keys.categories('h1'))?.status).toBe('success');
  });
});

describe('кеш привʼязаний до користувача', () => {
  const seedA = async (storage: Storage) => {
    const client = createAppQueryClient({ persist: true, retry: false });
    const cache = createUserQueryCache(client, storage);
    cache.bind('user-a');
    client.setQueryData(['households', 'user-a'], [{ id: 'hh-a', name: 'Сімʼя' }]);
    client.setQueryData(keys.accounts('hh-a'), [{ id: 'acc-a', name: 'Картка A' }]);
    await new Promise((r) => setTimeout(r, 300));
    return { client, cache };
  };

  it('після reload іншим користувачем не відновлює чужий знімок і стирає його', async () => {
    const storage = new MemoryStorage();
    await seedA(storage);
    const next = createAppQueryClient({ persist: true, retry: false });
    createUserQueryCache(next, storage).bind('user-b');
    expect(next.getQueryCache().getAll()).toHaveLength(0);
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY) ?? '').not.toContain('Картка A');
  });

  it('зміна користувача без reload чистить памʼять і сховище', async () => {
    const storage = new MemoryStorage();
    const { client, cache } = await seedA(storage);
    cache.bind('user-b');
    expect(client.getQueryData(keys.accounts('hh-a'))).toBeUndefined();
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    client.setQueryData(['households', 'user-b'], [{ id: 'hh-b', name: 'Демо-бюджет' }]);
    await new Promise((r) => setTimeout(r, 300));
    const raw = storage.getItem(QUERY_CACHE_STORAGE_KEY) ?? '';
    expect(raw).toContain('"userId":"user-b"');
    expect(raw).not.toContain('Сімʼя');
  });

  it('вихід (null) стирає кеш у памʼяті й сховищі і більше нічого не пише', async () => {
    const storage = new MemoryStorage();
    const { client, cache } = await seedA(storage);
    cache.bind(null);
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
    client.setQueryData(keys.accounts('hh-x'), [{ id: 'late' }]);
    await new Promise((r) => setTimeout(r, 300));
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeNull();
  });

  it('старий кеш v1 без власника видаляється і не читається', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      'crab.query-cache.v1',
      JSON.stringify({
        v: 1,
        queries: [{ queryKey: ['households'], dataUpdatedAt: Date.now(), data: [{ id: 'hh-a' }] }],
      }),
    );
    const client = createAppQueryClient({ persist: true, retry: false });
    createUserQueryCache(client, storage).bind('user-b');
    expect(client.getQueryData(['households'])).toBeUndefined();
    expect(storage.getItem('crab.query-cache.v1')).toBeNull();
  });
});
