import { describe, expect, it } from 'vitest';
import { createFinanceServices } from '../app/index.js';
import { createMemoryRepository } from '../app/memory-repository.js';
import type { FinanceRepository } from '../app/ports.js';
import { withLookupCache } from './cached-repository.js';
import { TtlCache } from './ttl-cache.js';

describe('withLookupCache', () => {
  it('не повторює читання довідників у межах TTL і скидає кеш після зміни', async () => {
    const repo = createMemoryRepository({ userId: 'user-1' });
    let lists = 0;
    const inner: FinanceRepository = {
      ...repo,
      listCategories: (hid) => {
        lists += 1;
        return repo.listCategories(hid);
      },
    };
    const cache = new TtlCache();
    const cached = withLookupCache(inner, { cache, userId: 'user-1' });
    const svc = createFinanceServices(cached);
    const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });

    const first = await cached.listCategories(hid);
    const second = await cached.listCategories(hid);
    expect(second).toBe(first);
    expect(lists).toBe(1);

    await svc.categories.create({ householdId: hid, name: 'Таксі' });
    const third = await cached.listCategories(hid);
    expect(lists).toBe(2);
    expect(third.some((c) => c.name === 'Таксі')).toBe(true);
  });

  it('не віддає правила одного користувача іншому в спільному isolate', async () => {
    const repo = createMemoryRepository({ userId: 'user-1' });
    const cache = new TtlCache();
    const a = withLookupCache(repo, { cache, userId: 'user-1' });
    const svc = createFinanceServices(a);
    const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
    const food = await svc.categories.create({ householdId: hid, name: 'Їжа' });
    await a.learnCategoryRule(hid, 'кава', food.id);

    const forA = await a.listCategoryRules(hid);
    expect(forA).toHaveLength(1);

    let loads = 0;
    const counted: FinanceRepository = {
      ...repo,
      listCategoryRules: (id) => {
        loads += 1;
        return repo.listCategoryRules(id);
      },
    };
    const b = withLookupCache(counted, { cache, userId: 'user-2' });
    await b.listCategoryRules(hid);
    await b.listCategoryRules(hid);
    expect(loads).toBe(1);
    await a.listCategoryRules(hid);
    expect(loads).toBe(1);
  });
});
