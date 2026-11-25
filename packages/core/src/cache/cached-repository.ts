import { LOOKUP_TTL, TtlCache } from './ttl-cache.js';
import type { FinanceRepository } from '../app/ports.js';

export interface LookupCacheOptions {
  readonly cache?: TtlCache;
  /**
   * Id користувача сесії: правила, налаштування і список household — особисті,
   * тож ключ обовʼязково містить userId (спільний isolate не змішує учасників).
   */
  readonly userId: string;
}

/**
 * Обгортка репозиторію: кешує стабільні довідники (категорії, правила, рахунки,
 * налаштування, список household) у памʼяті isolate з TTL. Записи інвалідовуються
 * на відповідних мутаціях.
 */
export function withLookupCache(
  repo: FinanceRepository,
  options: LookupCacheOptions,
): FinanceRepository {
  const cache = options.cache ?? new TtlCache();
  const uid = options.userId;

  const wrap =
    <A extends unknown[], R>(
      key: (...args: A) => string,
      ttl: number,
      fn: (...args: A) => Promise<R>,
    ) =>
    (...args: A): Promise<R> =>
      cache.getOrSet(key(...args), ttl, () => fn(...args));

  const drop = (...keys: string[]) => {
    for (const key of keys) cache.delete(key);
  };

  return {
    ...repo,

    listHouseholds: wrap(
      () => `households:${uid}`,
      LOOKUP_TTL.households,
      () => repo.listHouseholds(),
    ),
    createHousehold: async (input) => {
      const id = await repo.createHousehold(input);
      drop(`households:${uid}`);
      return id;
    },
    updateHousehold: async (id, patch) => {
      await repo.updateHousehold(id, patch);
      drop(`households:${uid}`, `settings:${uid}:${id}`);
    },
    setCurrentHousehold: async (id) => {
      await repo.setCurrentHousehold(id);
      drop(`households:${uid}`);
    },
    deleteHousehold: async (id) => {
      await repo.deleteHousehold(id);
      drop(`households:${uid}`, `settings:${uid}:${id}`);
    },
    restoreHousehold: async (id) => {
      await repo.restoreHousehold(id);
      drop(`households:${uid}`);
    },
    acceptInvite: async (token, displayName) => {
      const id = await repo.acceptInvite(token, displayName);
      drop(`households:${uid}`);
      return id;
    },
    memberSettings: wrap(
      (hid) => `settings:${uid}:${hid}`,
      LOOKUP_TTL.settings,
      (hid) => repo.memberSettings(hid),
    ),
    setMyDisplayName: async (hid, displayName) => {
      await repo.setMyDisplayName(hid, displayName);
      drop(`settings:${uid}:${hid}`);
    },
    setDefaultAccount: async (hid, accountId) => {
      await repo.setDefaultAccount(hid, accountId);
      drop(`settings:${uid}:${hid}`);
    },
    setBudgetNotifications: async (hid, enabled) => {
      await repo.setBudgetNotifications(hid, enabled);
      drop(`settings:${uid}:${hid}`);
    },

    listAccounts: wrap(
      (hid) => `accounts:${hid}`,
      LOOKUP_TTL.accounts,
      (hid) => repo.listAccounts(hid),
    ),
    createAccount: async (input) => {
      const acc = await repo.createAccount(input);
      drop(`accounts:${input.householdId}`);
      return acc;
    },
    updateAccount: async (id, patch) => {
      const acc = await repo.updateAccount(id, patch);
      drop(`accounts:${acc.householdId}`);
      return acc;
    },

    listCategories: wrap(
      (hid) => `categories:${hid}`,
      LOOKUP_TTL.categories,
      (hid) => repo.listCategories(hid),
    ),
    createCategory: async (input) => {
      const cat = await repo.createCategory(input);
      drop(`categories:${input.householdId}`);
      return cat;
    },
    updateCategory: async (id, patch) => {
      const cat = await repo.updateCategory(id, patch);
      drop(`categories:${cat.householdId}`);
      return cat;
    },

    listCategoryRules: wrap(
      (hid) => `rules:${uid}:${hid}`,
      LOOKUP_TTL.rules,
      (hid) => repo.listCategoryRules(hid),
    ),
    learnCategoryRule: async (hid, pattern, categoryId) => {
      const rule = await repo.learnCategoryRule(hid, pattern, categoryId);
      drop(`rules:${uid}:${hid}`);
      return rule;
    },
    deleteCategoryRule: async (id) => {
      await repo.deleteCategoryRule(id);
      cache.deletePrefix(`rules:${uid}:`);
    },
  };
}
