import { convert, createFxRateSnapshot } from '../money/fx.js';
import { money } from '../money/money.js';
import type { CurrencyCode } from '../money/currency.js';
import { householdSettings } from '../household.js';
import { ConflictError, FxRateMissingError, NotFoundError } from './errors.js';
import type { Account, Category, Household, Member, PeriodTotalRow, Transaction } from './model.js';
import type { FinanceRepository, NewTransactionRecord, TransactionPatchRecord } from './ports.js';

/**
 * In-memory реалізація порту для unit-тестів сервісів і компонентів UI.
 * Імітує ключову поведінку БД: base_amount через FX, ідемпотентність, soft delete, undo.
 * НЕ імітує RLS — права перевіряються pgTAP-тестами.
 */
export function createMemoryRepository(
  seed: {
    userId?: string;
    fxRates?: Record<string, string>; // 'USD/UAH' → '41.2345'
  } = {},
): FinanceRepository & {
  households: Household[];
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
} {
  const userId = seed.userId ?? 'user-1';
  const households: Household[] = [];
  const accounts: Account[] = [];
  const categories: Category[] = [];
  const transactions: Transaction[] = [];
  const history = new Map<string, Transaction[]>(); // стан ДО кожної дії (для undo)
  const members = new Map<string, Member[]>();
  let seq = 0;
  const id = (prefix: string) => `${prefix}-${String(++seq)}`;

  function household(hid: string): Household {
    const h = households.find((x) => x.id === hid && x.deletedAt === null);
    if (!h) throw new NotFoundError('Household not found');
    return h;
  }

  function baseAmount(
    rec: { amountMinor: bigint; currency: CurrencyCode; fxRate: string | null },
    base: CurrencyCode,
  ) {
    if (rec.currency === base) return { baseMinor: rec.amountMinor, fxRate: null };
    const rate = rec.fxRate ?? seed.fxRates?.[`${rec.currency}/${base}`];
    if (!rate) throw new FxRateMissingError();
    const snap = createFxRateSnapshot({ base: rec.currency, quote: base, rate, asOf: 'memory' });
    return { baseMinor: convert(money(rec.amountMinor, rec.currency), snap).amount, fxRate: rate };
  }

  function replace(tx: Transaction, next: Transaction): Transaction {
    const list = history.get(tx.id) ?? [];
    list.push(tx);
    history.set(tx.id, list);
    transactions[transactions.indexOf(tx)] = next;
    return next;
  }

  const repo: FinanceRepository = {
    listHouseholds: () => Promise.resolve([...households]),
    createHousehold(input) {
      const hid = id('hh');
      households.forEach((h, i) => (households[i] = { ...h, isCurrent: false }));
      households.push({
        id: hid,
        name: input.name,
        role: 'owner',
        settings: householdSettings({
          baseCurrency: input.baseCurrency,
          timeZone: input.timeZone,
          monthStartDay: input.monthStartDay,
        }),
        locale: input.locale,
        deletedAt: null,
        isCurrent: true,
      });
      members.set(hid, [{ userId, displayName: input.displayName, role: 'owner' }]);
      return Promise.resolve(hid);
    },
    updateHousehold(hid, patch) {
      const h = household(hid);
      const i = households.indexOf(h);
      households[i] = {
        ...h,
        name: patch.name ?? h.name,
        locale: patch.locale ?? h.locale,
        settings: householdSettings({
          baseCurrency: h.settings.baseCurrency,
          timeZone: patch.timeZone ?? h.settings.timeZone,
          monthStartDay: patch.monthStartDay ?? h.settings.monthStartDay,
        }),
      };
      return Promise.resolve();
    },
    setCurrentHousehold(hid) {
      households.forEach((h, i) => (households[i] = { ...h, isCurrent: h.id === hid }));
      return Promise.resolve();
    },
    deleteHousehold(hid) {
      const h = household(hid);
      households[households.indexOf(h)] = {
        ...h,
        deletedAt: new Date().toISOString(),
        isCurrent: false,
      };
      return Promise.resolve();
    },
    restoreHousehold(hid) {
      const h = households.find((x) => x.id === hid);
      if (!h) throw new NotFoundError();
      households[households.indexOf(h)] = { ...h, deletedAt: null };
      return Promise.resolve();
    },
    createInvite: () =>
      Promise.resolve({ token: 'a'.repeat(48), expiresAt: new Date().toISOString() }),
    acceptInvite: () => Promise.reject(new NotFoundError('Invite is invalid or expired')),
    listMembers: (hid) => Promise.resolve(members.get(hid) ?? []),

    listAccounts: (hid) => Promise.resolve(accounts.filter((a) => a.householdId === hid)),
    accountBalances(hid) {
      return Promise.resolve(
        accounts
          .filter((a) => a.householdId === hid && !a.archived)
          .map((a) => ({
            accountId: a.id,
            balanceMinor: transactions
              .filter((t) => t.accountId === a.id && t.deletedAt === null)
              .reduce(
                (acc, t) => acc + (t.type === 'income' ? t.amount.amount : -t.amount.amount),
                a.openingBalance.amount,
              ),
          })),
      );
    },
    createAccount(input) {
      const a: Account = {
        id: id('acc'),
        householdId: input.householdId,
        name: input.name,
        type: input.type,
        currency: input.currency,
        openingBalance: money(input.openingBalanceMinor, input.currency),
        isActive: true,
        sortOrder: input.sortOrder,
        archived: false,
      };
      accounts.push(a);
      return Promise.resolve(a);
    },
    updateAccount(aid, patch) {
      const a = accounts.find((x) => x.id === aid);
      if (!a) throw new NotFoundError();
      const next: Account = {
        ...a,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.openingBalanceMinor !== undefined
          ? { openingBalance: money(patch.openingBalanceMinor, a.currency) }
          : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      };
      accounts[accounts.indexOf(a)] = next;
      return Promise.resolve(next);
    },

    listCategories: (hid) => Promise.resolve(categories.filter((c) => c.householdId === hid)),
    createCategory(input) {
      const c: Category = {
        id: id('cat'),
        ...input,
        isSystem: false,
        sortOrder: 0,
        archived: false,
      };
      categories.push(c);
      return Promise.resolve(c);
    },
    updateCategory(cid, patch) {
      const c = categories.find((x) => x.id === cid);
      if (!c) throw new NotFoundError();
      const next: Category = {
        ...c,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
        ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      };
      categories[categories.indexOf(c)] = next;
      return Promise.resolve(next);
    },

    getTransaction: (tid) => Promise.resolve(transactions.find((t) => t.id === tid) ?? null),
    listTransactions(filter) {
      return Promise.resolve(
        transactions
          .filter(
            (t) =>
              t.householdId === filter.householdId &&
              t.deletedAt === null &&
              t.localDate >= filter.from &&
              t.localDate < filter.to &&
              (filter.accountId === undefined || t.accountId === filter.accountId) &&
              (filter.categoryIds === undefined ||
                (t.categoryId !== null && filter.categoryIds.includes(t.categoryId))) &&
              (filter.isShared === undefined || t.isShared === filter.isShared) &&
              (filter.type === undefined || t.type === filter.type),
          )
          .sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1)),
      );
    },
    createTransaction(input: NewTransactionRecord) {
      if (input.idempotencyKey) {
        const dup = transactions.find(
          (t) => t.householdId === input.householdId && dupKeys.get(t.id) === input.idempotencyKey,
        );
        if (dup) return Promise.resolve(dup);
      }
      const h = household(input.householdId);
      const acc = accounts.find((a) => a.id === input.accountId);
      if (!acc) throw new NotFoundError('Account not found');
      const { baseMinor, fxRate } = baseAmount(
        { amountMinor: input.amountMinor, currency: acc.currency, fxRate: input.fxRate },
        h.settings.baseCurrency,
      );
      const t: Transaction = {
        id: id('tx'),
        householdId: input.householdId,
        accountId: input.accountId,
        type: input.type,
        amount: money(input.amountMinor, acc.currency),
        baseAmount: money(baseMinor, h.settings.baseCurrency),
        fxRate,
        occurredAt: input.occurredAt,
        localDate: input.localDate,
        categoryId: input.categoryId,
        merchant: input.merchant,
        note: input.note,
        isShared: input.isShared,
        userId,
        source: input.source,
        deletedAt: null,
      };
      transactions.push(t);
      if (input.idempotencyKey) dupKeys.set(t.id, input.idempotencyKey);
      history.set(t.id, []);
      return Promise.resolve(t);
    },
    updateTransaction(tid, patch: TransactionPatchRecord) {
      const t = transactions.find((x) => x.id === tid && x.deletedAt === null);
      if (!t) throw new NotFoundError('Transaction not found');
      const h = household(t.householdId);
      const acc = accounts.find((a) => a.id === (patch.accountId ?? t.accountId));
      if (!acc) throw new NotFoundError('Account not found');
      const amountMinor = patch.amountMinor ?? t.amount.amount;
      const { baseMinor, fxRate } = baseAmount(
        {
          amountMinor,
          currency: acc.currency,
          fxRate: patch.fxRate ?? (acc.currency === t.amount.currency ? t.fxRate : null),
        },
        h.settings.baseCurrency,
      );
      return Promise.resolve(
        replace(t, {
          ...t,
          accountId: acc.id,
          type: patch.type ?? t.type,
          amount: money(amountMinor, acc.currency),
          baseAmount: money(baseMinor, h.settings.baseCurrency),
          fxRate,
          occurredAt: patch.occurredAt ?? t.occurredAt,
          localDate: patch.localDate ?? t.localDate,
          categoryId: patch.categoryId !== undefined ? patch.categoryId : t.categoryId,
          merchant: patch.merchant !== undefined ? patch.merchant : t.merchant,
          note: patch.note !== undefined ? patch.note : t.note,
          isShared: patch.isShared ?? t.isShared,
        }),
      );
    },
    deleteTransaction(tid) {
      const t = transactions.find((x) => x.id === tid && x.deletedAt === null);
      if (!t) throw new NotFoundError('Transaction not found');
      return Promise.resolve(replace(t, { ...t, deletedAt: new Date().toISOString() }));
    },
    undoTransaction(tid) {
      const t = transactions.find((x) => x.id === tid);
      const list = history.get(tid);
      if (!t || !list) throw new NotFoundError('Nothing to undo');
      const prev = list.pop();
      if (prev) {
        transactions[transactions.indexOf(t)] = prev;
        return Promise.resolve(prev);
      }
      if (t.deletedAt !== null) throw new ConflictError('Nothing to undo');
      // остання дія — створення: undo = soft delete
      const deleted = { ...t, deletedAt: new Date().toISOString() };
      transactions[transactions.indexOf(t)] = deleted;
      return Promise.resolve(deleted);
    },
    undoLastAction(hid) {
      const last = [...transactions].reverse().find((t) => t.householdId === hid);
      if (!last) throw new NotFoundError('Nothing to undo');
      return repo.undoTransaction(last.id);
    },
    periodTotals(filter) {
      const rows = new Map<string, PeriodTotalRow>();
      for (const t of transactions) {
        if (
          t.householdId !== filter.householdId ||
          t.deletedAt !== null ||
          t.localDate < filter.from ||
          t.localDate >= filter.to ||
          (filter.accountId !== undefined && t.accountId !== filter.accountId) ||
          (filter.isShared !== undefined && t.isShared !== filter.isShared)
        ) {
          continue;
        }
        const key = `${t.type}:${t.categoryId ?? ''}`;
        const r = rows.get(key) ?? {
          type: t.type,
          categoryId: t.categoryId,
          totalMinor: 0n,
          count: 0,
        };
        rows.set(key, { ...r, totalMinor: r.totalMinor + t.baseAmount.amount, count: r.count + 1 });
      }
      return Promise.resolve([...rows.values()]);
    },
  };
  const dupKeys = new Map<string, string>();

  return Object.assign(repo, { households, accounts, categories, transactions });
}
