import { money } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { keys } from './queries';
import {
  QUERY_CACHE_STORAGE_KEY,
  QUERY_STALE_TIME,
  createAppQueryClient,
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

  it('відновлює дані після reload і не повторює fetch, поки запис свіжий', async () => {
    const storage = new MemoryStorage();
    const first = createAppQueryClient({ persist: storage, retry: false });
    first.setQueryData(keys.categories('h1'), [{ id: 'c1', name: 'Їжа' }]);
    await new Promise((r) => setTimeout(r, 300));
    expect(storage.getItem(QUERY_CACHE_STORAGE_KEY)).toBeTruthy();

    const second = createAppQueryClient({ persist: storage, retry: false });
    expect(second.getQueryData(keys.categories('h1'))).toEqual([{ id: 'c1', name: 'Їжа' }]);
    expect(second.getQueryState(keys.categories('h1'))?.status).toBe('success');
  });
});
