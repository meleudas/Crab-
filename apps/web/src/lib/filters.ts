import type { Transaction, TransactionType } from '@crab/core';
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';

/**
 * Фільтри списку операцій. Усі живуть у query-параметрах URL зі стабільними читабельними
 * ключами — посиланням можна поділитися, і інший учасник побачить ті самі фільтри
 * (у межах свого доступу: невідомі йому id відкидаються з повідомленням).
 *
 *   m=2026-11 | from=2026-09-01&to=2026-11-30   період (to — включно)
 *   acc=<id>,<id>   рахунки          cat=<id>,<id>   категорії (з підкатегоріями)
 *   who=<userId>    учасники         type=expense|income
 *   min=100&max=2500  сума (у базовій валюті)      q=текст   пошук
 *   vis=shared|personal              sort=date|-date|amount|-amount
 */
export interface TxFilters {
  accounts: string[];
  categories: string[];
  members: string[];
  type: '' | TransactionType;
  min: string;
  max: string;
  q: string;
  vis: '' | 'shared' | 'personal';
  sort: SortKey;
}

export type SortKey = '-date' | 'date' | '-amount' | 'amount';
export const SORTS: SortKey[] = ['-date', 'date', '-amount', 'amount'];

export const FILTER_KEYS = ['acc', 'cat', 'who', 'type', 'min', 'max', 'q', 'vis', 'sort'] as const;

const ids = (v: string | null): string[] =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[\w-]{1,64}$/.test(s));

const amount = (v: string | null): string => {
  const s = (v ?? '').replace(',', '.').trim();
  return /^\d+(\.\d{1,2})?$/.test(s) ? s : '';
};

export function parseFilters(params: URLSearchParams): TxFilters {
  // Старі ключі (до редизайну) — для збережених посилань.
  const legacyVis = params.get('visibility');
  const type = params.get('type');
  const vis = params.get('vis') ?? legacyVis;
  const sort = params.get('sort') as SortKey | null;
  return {
    accounts: ids(params.get('acc') ?? params.get('account')),
    categories: ids(params.get('cat') ?? params.get('category')),
    members: ids(params.get('who') ?? params.get('member')),
    type: type === 'expense' || type === 'income' ? type : '',
    min: amount(params.get('min')),
    max: amount(params.get('max')),
    q: (params.get('q') ?? '').slice(0, 100),
    vis: vis === 'shared' || vis === 'personal' ? vis : '',
    sort: sort && SORTS.includes(sort) ? sort : '-date',
  };
}

export function writeFilters(params: URLSearchParams, f: TxFilters): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const k of [...FILTER_KEYS, 'account', 'category', 'member', 'visibility']) next.delete(k);
  if (f.accounts.length) next.set('acc', f.accounts.join(','));
  if (f.categories.length) next.set('cat', f.categories.join(','));
  if (f.members.length) next.set('who', f.members.join(','));
  if (f.type) next.set('type', f.type);
  if (f.min) next.set('min', f.min);
  if (f.max) next.set('max', f.max);
  if (f.q.trim()) next.set('q', f.q.trim());
  if (f.vis) next.set('vis', f.vis);
  if (f.sort !== '-date') next.set('sort', f.sort);
  return next;
}

export function activeFilterCount(f: TxFilters): number {
  return (
    f.accounts.length +
    f.categories.length +
    f.members.length +
    (f.type ? 1 : 0) +
    (f.min || f.max ? 1 : 0) +
    (f.q.trim() ? 1 : 0) +
    (f.vis ? 1 : 0)
  );
}

export const EMPTY_FILTERS: TxFilters = {
  accounts: [],
  categories: [],
  members: [],
  type: '',
  min: '',
  max: '',
  q: '',
  vis: '',
  sort: '-date',
};

/** Відкидає id, яких немає серед доступних; повертає, чи щось відкинуто. */
export function dropUnknown(
  f: TxFilters,
  known: { accounts?: Set<string>; categories?: Set<string>; members?: Set<string> },
): { filters: TxFilters; dropped: number } {
  let dropped = 0;
  const keep = (list: string[], set: Set<string> | undefined) => {
    if (!set) return list;
    const kept = list.filter((id) => set.has(id));
    dropped += list.length - kept.length;
    return kept;
  };
  return {
    filters: {
      ...f,
      accounts: keep(f.accounts, known.accounts),
      categories: keep(f.categories, known.categories),
      members: keep(f.members, known.members),
    },
    dropped,
  };
}

/** Мажорні одиниці суми в базовій валюті (для порівняння з min/max). */
function baseMajor(tx: Transaction): number {
  return Number(tx.baseAmount.amount) / 100;
}

/** Клієнтські фільтри поверх відповіді сервера (період/тип/видимість фільтрує сервер). */
export function applyClientFilters(
  items: readonly Transaction[],
  f: TxFilters,
  ctx: { categoryIds: Set<string> | null; search: (tx: Transaction) => string },
): Transaction[] {
  const accounts = f.accounts.length ? new Set(f.accounts) : null;
  const members = f.members.length ? new Set(f.members) : null;
  const min = f.min ? Number(f.min) : null;
  const max = f.max ? Number(f.max) : null;
  const q = f.q.trim().toLocaleLowerCase('uk');
  const out = items.filter(
    (tx) =>
      (!accounts || accounts.has(tx.accountId)) &&
      (!ctx.categoryIds || (tx.categoryId !== null && ctx.categoryIds.has(tx.categoryId))) &&
      (!members || members.has(tx.userId)) &&
      (min === null || baseMajor(tx) >= min) &&
      (max === null || baseMajor(tx) <= max) &&
      (!q || ctx.search(tx).toLocaleLowerCase('uk').includes(q)),
  );
  const dir = f.sort.startsWith('-') ? -1 : 1;
  const byAmount = f.sort.endsWith('amount');
  return out.sort((a, b) => {
    const d = byAmount
      ? Number(a.baseAmount.amount - b.baseAmount.amount)
      : a.localDate < b.localDate
        ? -1
        : a.localDate > b.localDate
          ? 1
          : a.occurredAt < b.occurredAt
            ? -1
            : a.occurredAt > b.occurredAt
              ? 1
              : 0;
    return d * dir;
  });
}

/**
 * Параметри URL із синхронним «останнім станом»: швидкі зміни фільтрів не перетирають одна
 * одну, історія оновлюється через replace (без засмічення «Назад»).
 */
export function useUrlState() {
  const [params, setParams] = useSearchParams();
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const update = (fn: (current: URLSearchParams) => URLSearchParams) => {
    const next = fn(new URLSearchParams(latest.current));
    if (next.toString() === latest.current.toString()) return;
    latest.current = next;
    setParams(next, { replace: true });
  };
  return { params, update };
}
