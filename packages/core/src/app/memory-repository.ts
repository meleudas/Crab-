import { convert, createFxRateSnapshot } from '../money/fx.js';
import { money } from '../money/money.js';
import type { CurrencyCode } from '../money/currency.js';
import { householdSettings } from '../household.js';
import { addDays, today } from '../time/local-date.js';
import { householdMonthOf } from '../time/period.js';
import {
  ConfirmationError,
  ConflictError,
  FxRateMissingError,
  NotFoundError,
  ValidationError,
} from './errors.js';
import type {
  ConfirmMailboxEntry,
  DestructiveAction,
  DestructiveChallenge,
  DestructiveExecuteResult,
  DestructivePreview,
} from './destructive.js';
import { destructiveConfirmPhrase, isDestructiveAction } from './destructive.js';
import { receiptGroups, receiptSumOk } from './receipts.js';
import { createMemoryAdvisor } from './memory-advisor.js';
import { createMemoryAnalytics } from './memory-analytics.js';
import { createMemoryPlanning } from './memory-planning.js';
import { type InstantInput, instantToISO, now } from '../time/instant.js';
import { RATE_LIMITS, rateWindow } from './rate-limits.js';
import type { LocalDate } from '../time/local-date.js';
import type {
  Account,
  Budget,
  BudgetState,
  Category,
  CategoryRule,
  Household,
  Member,
  PeriodTotalRow,
  Receipt,
  ReceiptItem,
  RecurringOccurrence,
  Transaction,
  Transfer,
} from './model.js';
import type {
  FinanceRepository,
  NewTransactionRecord,
  NewTransferRecord,
  TransactionPatchRecord,
  TransferPatchRecord,
} from './ports.js';

/**
 * In-memory реалізація порту для unit-тестів сервісів і компонентів UI.
 * Імітує ключову поведінку БД: base_amount через FX, ідемпотентність, soft delete, undo.
 * НЕ імітує RLS — права перевіряються pgTAP-тестами.
 */
export function createMemoryRepository(
  seed: {
    userId?: string;
    fxRates?: Record<string, string>; // 'USD/UAH' → '41.2345'
    /** Аналог тригера transactions_budget_check: витрата створена/змінена/відновлена. */
    onExpenseChange?: (householdId: string, localDate: LocalDate) => void;
    /** Аналог тригера transactions_price_check (фаза 7): нова транзакція. */
    onTransactionCreated?: (t: Transaction) => void;
    /** Годинник для «сьогодні» розкладу платежів (фаза 7). */
    clock?: () => InstantInput;
  } = {},
): FinanceRepository & {
  households: Household[];
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  transfers: Transfer[];
  budgets: Budget[];
  budgetLimits: { budgetId: string; month: LocalDate; amountMinor: bigint }[];
  categoryRules: CategoryRule[];
  receipts: Receipt[];
  /** Фото в «Storage»: шлях → байти. */
  receiptImages: Map<string, Uint8Array>;
  /** Листи з кодом підтвердження (для unit-тестів). */
  confirmMailbox: ConfirmMailboxEntry[];
  /** Для тестів: імітація private.set_destructive_email_delivery. Типово увімкнено. */
  setDestructiveEmailDelivery(enabled: boolean): void;
  linkTelegram(token: string, username: string | null): void;
  /** Фаза 7: внутрішній стан планування (цілі, платежі, випадки). */
  planning: ReturnType<typeof createMemoryPlanning>;
  /** Аналог cron private.schedule_recurring: випадки, про які треба нагадати. */
  scheduleRecurring(): RecurringOccurrence[];
  /** Тестовий хелпер: витрата на AI (аналог llm_calls.cost_usd). */
  recordAiCost(householdId: string, costUsd: number): void;
} {
  const userId = seed.userId ?? 'user-1';
  const households: Household[] = [];
  const accounts: Account[] = [];
  const categories: Category[] = [];
  const transactions: Transaction[] = [];
  const transfers: Transfer[] = [];
  const transferHistory = new Map<string, Transfer[]>();
  const budgets: Budget[] = [];
  const archivedBudgets = new Set<string>();
  const budgetLimits: { budgetId: string; month: LocalDate; amountMinor: bigint }[] = [];
  // журнал моїх дій для /undo (аналог audit_log)
  const actions: {
    entityType: 'transaction' | 'transfer' | 'receipt';
    entityId: string;
    /** Дія-undo: стан до неї (щоб повторний /undo повернув). */
    undoOf?: { kind: 'transaction'; state: Transaction } | { kind: 'transfer'; state: Transfer };
  }[] = [];
  const defaultAccounts = new Map<string, string | null>();
  const budgetAlertsOff = new Set<string>();
  const recurringOff = new Set<string>();
  const digestOff = new Set<string>();
  const categoryRules: CategoryRule[] = [];
  const receipts: Receipt[] = [];
  const receiptImages = new Map<string, Uint8Array>();
  const aiCosts: { householdId: string; costUsd: number }[] = [];
  const aiLimits = new Map<string, number>();
  const notifyExpense = (t: Transaction) => {
    if (t.type === 'expense' && t.deletedAt === null)
      seed.onExpenseChange?.(t.householdId, t.localDate);
  };
  const telegramTokens = new Map<string, { householdId: string; expiresAt: string }>();
  let telegramLink: { id: string; username: string | null; linkedAt: string } | null = null;
  const history = new Map<string, Transaction[]>(); // стан ДО кожної дії (для undo)
  const members = new Map<string, Member[]>();
  const confirmMailbox: ConfirmMailboxEntry[] = [];
  let emailDelivery = true;
  const confirmations: {
    id: string;
    action: DestructiveAction;
    householdId: string;
    targets: string[];
    code: string;
    linkToken: string;
    preview: DestructivePreview;
    attempts: number;
    expiresAt: number;
    usedAt: number | null;
    lastSentAt: number;
    createdAt: number;
  }[] = [];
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
    actions.push({ entityType: 'transaction', entityId: tx.id });
    notifyExpense(next);
    return next;
  }

  const clock = seed.clock ?? now;
  const rateHits = new Map<string, number>();
  const planning = createMemoryPlanning({
    userId,
    clock,
    household,
    accounts,
    categories,
    transactions,
    createTransaction: (input) => repo.createTransaction(input),
    toBase(amountMinor, currency, base) {
      try {
        return baseAmount({ amountMinor, currency, fxRate: null }, base).baseMinor;
      } catch {
        return null;
      }
    },
    id,
  });

  const analytics = createMemoryAnalytics({
    household,
    accounts,
    transactions,
    transfers,
    fxRates: seed.fxRates,
  });

  const advisor = createMemoryAdvisor({ id, nowIso: () => new Date().toISOString() });

  const repo: FinanceRepository = {
    ...planning.methods,
    ...analytics,
    listAdvisorMessages: advisor.listAdvisorMessages,
    addAdvisorMessage: advisor.addAdvisorMessage,
    clearAdvisorMessages: advisor.clearAdvisorMessages,
    createAdvisorAction: advisor.createAdvisorAction,
    getAdvisorAction: advisor.getAdvisorAction,
    listAdvisorActions: advisor.listAdvisorActions,
    transitionAdvisorAction: advisor.transitionAdvisorAction,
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
    memberSettings(hid) {
      const h = household(hid);
      const me = (members.get(hid) ?? []).find((m) => m.userId === userId);
      return Promise.resolve({
        role: h.role,
        displayName: me?.displayName ?? '',
        defaultAccountId: defaultAccounts.get(hid) ?? null,
        budgetAlerts: !budgetAlertsOff.has(hid),
        recurringReminders: !recurringOff.has(hid),
        weeklyDigest: !digestOff.has(hid),
      });
    },
    setMyDisplayName(hid, displayName) {
      household(hid);
      const list = members.get(hid) ?? [];
      if (!list.some((m) => m.userId === userId)) throw new NotFoundError();
      members.set(
        hid,
        list.map((m) => (m.userId === userId ? { ...m, displayName } : m)),
      );
      return Promise.resolve();
    },
    setDefaultAccount(hid, accountId) {
      household(hid);
      if (
        accountId !== null &&
        !accounts.some((a) => a.id === accountId && a.householdId === hid)
      ) {
        throw new NotFoundError('Account not found');
      }
      defaultAccounts.set(hid, accountId);
      return Promise.resolve();
    },
    setBudgetNotifications(hid, enabled) {
      household(hid);
      if (enabled) budgetAlertsOff.delete(hid);
      else budgetAlertsOff.add(hid);
      return Promise.resolve();
    },
    setNotificationPrefs(hid, prefs) {
      household(hid);
      const apply = (set: Set<string>, value: boolean | undefined) => {
        if (value === true) set.delete(hid);
        else if (value === false) set.add(hid);
      };
      apply(budgetAlertsOff, prefs.budget);
      apply(recurringOff, prefs.recurring);
      apply(digestOff, prefs.digest);
      return Promise.resolve();
    },
    createTelegramLinkToken(hid) {
      household(hid);
      const token = `${'ab'.repeat(20)}${String(++seq).padStart(8, '0')}`;
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      telegramTokens.set(token, { householdId: hid, expiresAt });
      return Promise.resolve({ token, expiresAt });
    },
    getTelegramLink: () => Promise.resolve(telegramLink),
    revokeTelegramLink(linkId) {
      if (telegramLink?.id !== linkId) throw new NotFoundError('Link not found');
      telegramLink = null;
      return Promise.resolve();
    },

    listAccounts: (hid) => Promise.resolve(accounts.filter((a) => a.householdId === hid)),
    accountValuations(hid) {
      const base = household(hid).settings.baseCurrency;
      return Promise.resolve(
        accounts
          .filter((a) => a.householdId === hid && !a.archived)
          .map((a) => {
            const balanceMinor =
              transactions
                .filter((t) => t.accountId === a.id && t.deletedAt === null)
                .reduce(
                  (acc, t) => acc + (t.type === 'income' ? t.amount.amount : -t.amount.amount),
                  a.openingBalance.amount,
                ) +
              transfers
                .filter((t) => t.deletedAt === null)
                .reduce(
                  (acc, t) =>
                    acc +
                    (t.toAccountId === a.id ? t.toAmount.amount : 0n) -
                    (t.fromAccountId === a.id ? t.fromAmount.amount : 0n),
                  0n,
                );
            const rate =
              a.currency === base ? null : (seed.fxRates?.[`${a.currency}/${base}`] ?? null);
            return {
              accountId: a.id,
              balanceMinor,
              baseBalanceMinor:
                a.currency === base
                  ? balanceMinor
                  : rate === null
                    ? null
                    : baseAmount(
                        { amountMinor: balanceMinor, currency: a.currency, fxRate: rate },
                        base,
                      ).baseMinor,
              fxRate: rate,
              fxRateSource: rate === null ? null : ('nbu' as const),
              fxRateDate: rate === null ? null : ('2026-11-24' as LocalDate),
            };
          }),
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
      if (patch.archived === true && !a.archived && accountHasActivity(aid))
        throw new ConfirmationError('required');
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

    listCategoryRules: (hid) => Promise.resolve(categoryRules.filter((r) => r.householdId === hid)),
    learnCategoryRule(hid, pattern, categoryId) {
      household(hid);
      if (!categories.some((c) => c.id === categoryId && c.householdId === hid && !c.archived)) {
        throw new NotFoundError('Category not found');
      }
      const existing = categoryRules.find((r) => r.householdId === hid && r.pattern === pattern);
      const rule: CategoryRule = {
        id: existing?.id ?? id('rule'),
        householdId: hid,
        pattern,
        categoryId,
        hits: existing?.hits ?? 0,
        updatedAt: new Date(Date.now() + seq).toISOString(),
      };
      if (existing) categoryRules[categoryRules.indexOf(existing)] = rule;
      else categoryRules.push(rule);
      return Promise.resolve(rule);
    },
    deleteCategoryRule(rid) {
      const i = categoryRules.findIndex((r) => r.id === rid);
      if (i >= 0) categoryRules.splice(i, 1);
      return Promise.resolve();
    },
    touchCategoryRule(rid) {
      const r = categoryRules.find((x) => x.id === rid);
      if (r) categoryRules[categoryRules.indexOf(r)] = { ...r, hits: r.hits + 1 };
      return Promise.resolve();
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
              (filter.userId === undefined || t.userId === filter.userId) &&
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
        receiptId: currentReceiptId,
        deletedAt: null,
      };
      transactions.push(t);
      if (input.idempotencyKey) dupKeys.set(t.id, input.idempotencyKey);
      history.set(t.id, []);
      actions.push({ entityType: 'transaction', entityId: t.id });
      notifyExpense(t);
      planning.matchTransaction(t);
      seed.onTransactionCreated?.(t);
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
        notifyExpense(prev);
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
    // Як у БД: /undo скасовує мою останню дію; сам undo — теж дія, тож повторний /undo її повертає.
    async undoLastEntry(hid) {
      household(hid);
      const last = actions.at(-1);
      if (!last) throw new NotFoundError('Nothing to undo');
      const { entityType, entityId } = last;
      if (entityType === 'receipt') {
        const own = transactions.filter((t) => t.receiptId === entityId);
        const restore = own.every((t) => t.deletedAt !== null);
        for (const t of own) {
          const next = { ...t, deletedAt: restore ? null : new Date().toISOString() };
          transactions[transactions.indexOf(t)] = next;
          notifyExpense(next);
        }
        actions.push({ entityType, entityId });
        return { entityType, entityId };
      }
      if (entityType === 'transaction') {
        const i = transactions.findIndex((t) => t.id === entityId);
        const before = transactions[i];
        if (!before) throw new NotFoundError('Nothing to undo');
        if (last.undoOf?.kind === 'transaction') {
          transactions[i] = last.undoOf.state;
          notifyExpense(last.undoOf.state);
        } else await repo.undoTransaction(entityId);
        actions.push({ entityType, entityId, undoOf: { kind: 'transaction', state: before } });
      } else {
        const i = transfers.findIndex((t) => t.id === entityId);
        const before = transfers[i];
        if (!before) throw new NotFoundError('Nothing to undo');
        if (last.undoOf?.kind === 'transfer') transfers[i] = last.undoOf.state;
        else await repo.undoTransfer(entityId);
        actions.push({ entityType, entityId, undoOf: { kind: 'transfer', state: before } });
      }
      return { entityType, entityId };
    },
    // ---------- чеки (фаза 6) ----------
    createReceipt(input) {
      household(input.householdId);
      const rid = id('rc');
      const ext =
        input.mimeType === 'image/png' ? 'png' : input.mimeType === 'image/webp' ? 'webp' : 'jpg';
      const r: Receipt = {
        id: rid,
        householdId: input.householdId,
        userId,
        isShared: input.isShared,
        status: 'processing',
        storagePath: `${input.householdId}/${rid}.${ext}`,
        imageHash: input.imageHash,
        source: input.source,
        merchant: null,
        total: null,
        purchasedOn: null,
        fiscalNumber: null,
        confidence: null,
        review: [],
        accountId: null,
        createdAt: new Date(Date.now() + seq).toISOString(),
        savedAt: null,
        items: [],
      };
      receipts.push(r);
      return Promise.resolve(r);
    },
    uploadReceiptImage(path, data) {
      receiptImages.set(path, data);
      return Promise.resolve();
    },
    receiptImageUrl: (path, ttl) => Promise.resolve(`memory://receipts/${path}?ttl=${String(ttl)}`),
    removeReceiptImage(path) {
      receiptImages.delete(path);
      return Promise.resolve();
    },
    setReceiptParse(rid, parse) {
      const r = receipts.find((x) => x.id === rid);
      if (!r) throw new NotFoundError('Receipt not found');
      if (!['processing', 'parsed', 'failed'].includes(r.status))
        throw new ConflictError('Receipt is closed');
      const h = household(r.householdId);
      const currency = parse.currency ?? h.settings.baseCurrency;
      const items: ReceiptItem[] = parse.items.map((it, i) => ({
        id: id('ri'),
        position: i + 1,
        name: it.name,
        quantity: it.quantity,
        amount: money(it.amountMinor, currency),
        categoryId: it.categoryId,
        categorySource: it.categorySource,
        needsReview: it.needsReview,
      }));
      const next: Receipt = {
        ...r,
        status: parse.status,
        merchant: parse.merchant,
        total: parse.totalMinor === null ? null : money(parse.totalMinor, currency),
        purchasedOn: parse.purchasedOn,
        fiscalNumber: parse.fiscalNumber,
        confidence: parse.confidence,
        review: [...parse.review],
        items,
      };
      receipts[receipts.indexOf(r)] = next;
      return Promise.resolve(next);
    },
    getReceipt: (rid) => Promise.resolve(receipts.find((r) => r.id === rid) ?? null),
    listReceipts: (hid, limit) =>
      Promise.resolve(
        receipts
          .filter((r) => r.householdId === hid)
          .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
          .slice(0, limit),
      ),
    findSimilarReceipts(rid) {
      const r = receipts.find((x) => x.id === rid);
      if (!r) return Promise.resolve([]);
      return Promise.resolve(
        receipts
          .filter(
            (o) =>
              o.householdId === r.householdId &&
              o.id !== r.id &&
              o.status === 'saved' &&
              (o.imageHash === r.imageHash ||
                (r.total !== null &&
                  o.total?.amount === r.total.amount &&
                  o.purchasedOn === r.purchasedOn &&
                  (o.merchant ?? '').toLowerCase() === (r.merchant ?? '').toLowerCase())),
          )
          .map((o) => ({
            id: o.id,
            merchant: o.merchant,
            total: o.total,
            purchasedOn: o.purchasedOn,
            savedAt: o.savedAt,
            match: o.imageHash === r.imageHash ? ('image' as const) : ('details' as const),
          })),
      );
    },
    async confirmReceipt(input) {
      const r = receipts.find((x) => x.id === input.receiptId);
      if (!r) throw new NotFoundError('Receipt not found');
      if (r.status === 'saved') return transactions.filter((t) => t.receiptId === r.id);
      if (r.status !== 'parsed') throw new ConflictError('Receipt is closed');
      const h = household(r.householdId);
      const acc = accounts.find((a) => a.id === input.accountId && a.householdId === r.householdId);
      if (!acc) throw new NotFoundError('Account not found');
      const currency = r.total?.currency ?? h.settings.baseCurrency;
      if (acc.currency !== currency) throw new ValidationError('accountId', 'receipt_currency');
      const edits = new Map(input.items.map((i) => [i.id, i.categoryId]));
      const items = r.items.map((i) =>
        edits.has(i.id) && edits.get(i.id) !== i.categoryId
          ? { ...i, categoryId: edits.get(i.id) ?? null, categorySource: 'user' as const }
          : i,
      );
      for (const i of items) {
        const c = i.categoryId ? categories.find((x) => x.id === i.categoryId) : null;
        if (i.categoryId && (c?.kind !== 'expense' || c.archived))
          throw new ValidationError('categoryId', 'category_kind');
      }
      const totalMinor = input.totalMinor ?? r.total?.amount ?? null;
      if (totalMinor === null || totalMinor <= 0n) throw new ValidationError('total', 'required');
      const amounts = items.map((i) => ({ ...i, amountMinor: i.amount.amount }));
      if (!receiptSumOk(totalMinor, amounts))
        throw new ValidationError('total', 'receipt_sum_mismatch');
      const groups = receiptGroups(totalMinor, amounts);
      if (groups.some((g) => g.amountMinor <= 0n))
        throw new ValidationError('total', 'receipt_group_negative');
      const date = input.purchasedOn ?? r.purchasedOn ?? today(h.settings.timeZone);
      const merchant = input.merchant ?? r.merchant;
      const before = actions.length;
      const created: Transaction[] = [];
      currentReceiptId = r.id;
      try {
        for (const g of groups) {
          created.push(
            await repo.createTransaction({
              householdId: r.householdId,
              accountId: acc.id,
              type: 'expense',
              amountMinor: g.amountMinor,
              occurredAt: `${date}T10:00:00Z`,
              localDate: date,
              categoryId: g.categoryId,
              merchant,
              note:
                g.items
                  .map((i) => i.name)
                  .join(', ')
                  .slice(0, 300) || null,
              isShared: r.isShared,
              source: 'receipt',
              rawInput: null,
              idempotencyKey: `receipt:${r.id}:${g.categoryId ?? 'none'}`,
              fxRate: null,
            }),
          );
        }
      } finally {
        currentReceiptId = null;
      }
      actions.splice(before); // одна дія «чек» замість кількох транзакцій
      actions.push({ entityType: 'receipt', entityId: r.id });
      receipts[receipts.indexOf(r)] = {
        ...r,
        items,
        status: 'saved',
        total: money(totalMinor, currency),
        purchasedOn: date,
        merchant,
        accountId: acc.id,
        savedAt: new Date().toISOString(),
      };
      return created;
    },
    discardReceipt(rid) {
      const r = receipts.find((x) => x.id === rid);
      if (!r) throw new NotFoundError('Receipt not found');
      for (const t of transactions.filter((x) => x.receiptId === rid && x.deletedAt === null)) {
        transactions[transactions.indexOf(t)] = { ...t, deletedAt: new Date().toISOString() };
      }
      receipts[receipts.indexOf(r)] = { ...r, status: 'discarded' };
      return Promise.resolve(r.storagePath);
    },
    transactionsOfReceipt: (rid) =>
      Promise.resolve(transactions.filter((t) => t.receiptId === rid)),

    aiUsageToday(hid) {
      const h = household(hid);
      return Promise.resolve({
        spentUsd: aiCosts.filter((c) => c.householdId === hid).reduce((s, c) => s + c.costUsd, 0),
        limitUsd: aiLimits.get(hid) ?? 1,
        localDate: today(h.settings.timeZone),
      });
    },
    setAiDailyLimit(hid, limitUsd) {
      household(hid);
      aiLimits.set(hid, limitUsd);
      return Promise.resolve();
    },
    consumeRateLimit(hid, bucket) {
      household(hid);
      const rule = RATE_LIMITS[bucket];
      const nowMs = new Date(instantToISO(clock())).getTime();
      const w = rateWindow(nowMs, rule.windowSec);
      const key = `${hid}|${bucket}|${String(w.startMs)}`;
      const hits = (rateHits.get(key) ?? 0) + 1;
      rateHits.set(key, hits);
      return Promise.resolve({
        allowed: hits <= rule.limit,
        hits,
        limit: rule.limit,
        retryAfterSec: w.retryAfterSec,
      });
    },
    getTransfer: (tid) => Promise.resolve(transfers.find((t) => t.id === tid) ?? null),
    listTransfers(filter) {
      return Promise.resolve(
        transfers
          .filter(
            (t) =>
              t.householdId === filter.householdId &&
              t.deletedAt === null &&
              t.localDate >= filter.from &&
              t.localDate < filter.to &&
              (filter.accountId === undefined ||
                t.fromAccountId === filter.accountId ||
                t.toAccountId === filter.accountId),
          )
          .sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : -1)),
      );
    },
    createTransfer(input: NewTransferRecord) {
      if (input.idempotencyKey) {
        const dup = transfers.find((t) => dupKeys.get(t.id) === input.idempotencyKey);
        if (dup) return Promise.resolve(dup);
      }
      household(input.householdId);
      const from = accounts.find((a) => a.id === input.fromAccountId);
      const to = accounts.find((a) => a.id === input.toAccountId);
      if (!from || !to) throw new NotFoundError('Account not found');
      const priced = priceTransfer(
        from,
        to,
        input.fromAmountMinor,
        input.toAmountMinor,
        input.fxRate,
      );
      const t: Transfer = {
        id: id('tr'),
        householdId: input.householdId,
        fromAccountId: from.id,
        toAccountId: to.id,
        fromAmount: money(input.fromAmountMinor, from.currency),
        toAmount: money(priced.toMinor, to.currency),
        fxRate: priced.rate,
        fxRateSource: priced.rate === null ? null : 'manual',
        occurredAt: input.occurredAt,
        localDate: input.localDate,
        note: input.note,
        userId,
        source: input.source,
        deletedAt: null,
      };
      transfers.push(t);
      if (input.idempotencyKey) dupKeys.set(t.id, input.idempotencyKey);
      transferHistory.set(t.id, []);
      actions.push({ entityType: 'transfer', entityId: t.id });
      return Promise.resolve(t);
    },
    updateTransfer(tid, patch: TransferPatchRecord) {
      const t = transfers.find((x) => x.id === tid && x.deletedAt === null);
      if (!t) throw new NotFoundError('Transfer not found');
      const from = accounts.find((a) => a.id === (patch.fromAccountId ?? t.fromAccountId));
      const to = accounts.find((a) => a.id === (patch.toAccountId ?? t.toAccountId));
      if (!from || !to) throw new NotFoundError('Account not found');
      const fromMinor = patch.fromAmountMinor ?? t.fromAmount.amount;
      const priced = priceTransfer(
        from,
        to,
        fromMinor,
        patch.toAmountMinor ?? null,
        patch.fxRate ?? t.fxRate,
      );
      const next: Transfer = {
        ...t,
        fromAccountId: from.id,
        toAccountId: to.id,
        fromAmount: money(fromMinor, from.currency),
        toAmount: money(priced.toMinor, to.currency),
        fxRate: priced.rate,
        fxRateSource: priced.rate === null ? null : 'manual',
        occurredAt: patch.occurredAt ?? t.occurredAt,
        localDate: patch.localDate ?? t.localDate,
        note: patch.note !== undefined ? patch.note : t.note,
      };
      return Promise.resolve(replaceTransfer(t, next));
    },
    deleteTransfer(tid) {
      const t = transfers.find((x) => x.id === tid && x.deletedAt === null);
      if (!t) throw new NotFoundError('Transfer not found');
      return Promise.resolve(replaceTransfer(t, { ...t, deletedAt: new Date().toISOString() }));
    },
    undoTransfer(tid) {
      const t = transfers.find((x) => x.id === tid);
      const list = transferHistory.get(tid);
      if (!t || !list) throw new NotFoundError('Nothing to undo');
      const prev = list.pop();
      const next = prev ?? { ...t, deletedAt: new Date().toISOString() };
      transfers[transfers.indexOf(t)] = next;
      return Promise.resolve(next);
    },

    listBudgets: (hid) =>
      Promise.resolve(budgets.filter((b) => b.householdId === hid && !archivedBudgets.has(b.id))),
    setBudgetLimit(input) {
      const h = household(input.householdId);
      let b = budgets.find(
        (x) =>
          x.householdId === h.id && x.categoryId === input.categoryId && !archivedBudgets.has(x.id),
      );
      if (!b) {
        b = {
          id: id('bud'),
          householdId: h.id,
          categoryId: input.categoryId,
          warnPct: input.warnPct ?? 80,
        };
        budgets.push(b);
      } else if (input.warnPct !== null) {
        const next: Budget = { ...b, warnPct: input.warnPct };
        budgets[budgets.indexOf(b)] = next;
        b = next;
      }
      const budgetId = b.id;
      const existing = budgetLimits.find((l) => l.budgetId === budgetId && l.month === input.month);
      if (existing) existing.amountMinor = input.amountMinor;
      else budgetLimits.push({ budgetId, month: input.month, amountMinor: input.amountMinor });
      return Promise.resolve({ budgetId, warnPct: b.warnPct });
    },
    listBudgetLimits(hid) {
      const ids = new Set(
        budgets.filter((b) => b.householdId === hid && !archivedBudgets.has(b.id)).map((b) => b.id),
      );
      return Promise.resolve(
        budgetLimits.filter((l) => ids.has(l.budgetId)).map((l) => ({ ...l })),
      );
    },
    archiveBudget(bid) {
      if (!budgets.some((x) => x.id === bid)) throw new NotFoundError('Budget not found');
      archivedBudgets.add(bid);
      return Promise.resolve();
    },
    budgetStatus(filter) {
      const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
      const h = household(filter.householdId);
      const label = `${householdMonthOf(addDays(filter.to, -1), h.settings.monthStartDay).key}-01`;
      return Promise.resolve(
        budgets
          .filter((b) => b.householdId === filter.householdId && !archivedBudgets.has(b.id))
          .flatMap((b) => {
            const lim = budgetLimits
              .filter((l) => l.budgetId === b.id && l.month <= label)
              .sort((x, y) => (x.month < y.month ? 1 : -1))[0];
            if (!lim) return [];
            const spent = transactions
              .filter(
                (t) =>
                  t.householdId === filter.householdId &&
                  t.deletedAt === null &&
                  t.type === 'expense' &&
                  t.localDate >= filter.from &&
                  t.localDate < filter.to &&
                  (b.categoryId === null ||
                    t.categoryId === b.categoryId ||
                    (t.categoryId !== null && parentOf.get(t.categoryId) === b.categoryId)),
              )
              .reduce((acc, t) => acc + t.baseAmount.amount, 0n);
            const limit = lim.amountMinor;
            const status: BudgetState =
              spent > limit
                ? 'exceeded'
                : spent * 100n >= limit * BigInt(b.warnPct)
                  ? 'warning'
                  : 'ok';
            return {
              budgetId: b.id,
              categoryId: b.categoryId,
              limitMinor: limit,
              limitMonth: lim.month,
              warnPct: b.warnPct,
              spentMinor: spent,
              remainingMinor: limit - spent,
              usedPct: Number((spent * 1000n) / limit) / 10,
              status,
            };
          }),
      );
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
    getDestructiveChallenge(confirmationId) {
      const rec = confirmations.find((c) => c.id === confirmationId);
      if (!rec) throw new ConfirmationError('invalid');
      if (rec.usedAt !== null) throw new ConfirmationError('used');
      if (rec.expiresAt <= Date.now()) throw new ConfirmationError('expired');
      return Promise.resolve({
        expiresAt: new Date(rec.expiresAt).toISOString(),
        preview: rec.preview,
      });
    },
    previewDestructive(input) {
      return Promise.resolve(buildPreview(input.action, input.householdId, [...input.targets]));
    },
    requestDestructive(input) {
      const preview = buildPreview(input.action, input.householdId, [...input.targets]);
      if (!preview.requiresEmail) {
        // клієнт має викликати executeDestructiveDirect; тут все одно можна видати код
      }
      const hourAgo = Date.now() - 60 * 60 * 1000;
      if (confirmations.filter((c) => c.createdAt > hourAgo).length >= 10)
        throw new ConfirmationError('rate');
      const same = confirmations
        .filter(
          (c) =>
            c.action === preview.action &&
            c.householdId === preview.householdId &&
            sameIds(c.targets, preview.targetIds) &&
            c.usedAt === null &&
            c.expiresAt > Date.now(),
        )
        .at(-1);
      if (same && same.lastSentAt > Date.now() - 60_000) throw new ConfirmationError('cooldown');
      for (const c of confirmations) {
        if (
          c.action === preview.action &&
          c.householdId === preview.householdId &&
          sameIds(c.targets, preview.targetIds) &&
          c.usedAt === null
        )
          c.usedAt = Date.now();
      }
      const code = randomDigits(6);
      const linkToken = randomHex(32);
      const rec = {
        id: id('confirm'),
        action: preview.action,
        householdId: preview.householdId,
        targets: [...preview.targetIds],
        code,
        linkToken,
        preview,
        attempts: 0,
        expiresAt: Date.now() + 15 * 60 * 1000,
        usedAt: null as number | null,
        lastSentAt: Date.now(),
        createdAt: Date.now(),
      };
      confirmations.push(rec);
      confirmMailbox.push({
        toMasked: preview.emailMasked,
        code,
        linkToken,
        confirmationId: rec.id,
        preview,
      });
      const challenge: DestructiveChallenge = {
        id: rec.id,
        expiresAt: new Date(rec.expiresAt).toISOString(),
        resendAfter: new Date(rec.lastSentAt + 60_000).toISOString(),
        preview,
      };
      return Promise.resolve(challenge);
    },
    executeDestructive(confirmationId, creds) {
      const rec = confirmations.find((c) => c.id === confirmationId);
      if (!rec) throw new ConfirmationError('invalid');
      if (rec.usedAt !== null) throw new ConfirmationError('used');
      if (rec.expiresAt <= Date.now()) throw new ConfirmationError('expired');
      if (rec.attempts >= 5) throw new ConfirmationError('locked');
      const codeOk = creds.code?.trim() === rec.code;
      const linkOk = creds.linkToken?.trim() === rec.linkToken;
      if (!codeOk && !linkOk) {
        rec.attempts += 1;
        if (rec.attempts >= 5) throw new ConfirmationError('locked');
        throw new ConfirmationError('invalid');
      }
      rec.usedAt = Date.now();
      rec.attempts += 1;
      return Promise.resolve(performDestructive(rec.action, rec.householdId, rec.targets));
    },
    executeDestructiveDirect(input) {
      const preview = buildPreview(input.action, input.householdId, [...input.targets]);
      if (preview.requiresEmail) throw new ConfirmationError('required');
      if (preview.requiresTypedConfirm) {
        if ((input.confirmText ?? '').trim() !== preview.confirmPhrase)
          throw new ConfirmationError('mismatch');
      }
      return Promise.resolve(
        performDestructive(preview.action, preview.householdId, [...preview.targetIds]),
      );
    },
  };
  const dupKeys = new Map<string, string>();
  let currentReceiptId: string | null = null;

  function randomDigits(n: number): string {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return String((buf[0] ?? 0) % 10 ** n).padStart(n, '0');
  }
  function randomHex(bytes: number): string {
    const buf = new Uint8Array(bytes);
    crypto.getRandomValues(buf);
    return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  function sameIds(a: readonly string[], b: readonly string[]): boolean {
    const aa = [...a].sort();
    const bb = [...b].sort();
    return aa.length === bb.length && aa.every((v, i) => v === bb[i]);
  }
  function accountHasActivity(aid: string): boolean {
    return (
      transactions.some((t) => t.accountId === aid && t.deletedAt === null) ||
      transfers.some(
        (t) => t.deletedAt === null && (t.fromAccountId === aid || t.toAccountId === aid),
      )
    );
  }
  function maskEmail(email: string): string {
    const at = email.indexOf('@');
    if (at < 1) return '***';
    return `${email[0]}***${email.slice(at)}`;
  }
  function confirmFlags(critical: boolean, targetName: string | null) {
    return {
      requiresEmail: critical && emailDelivery,
      requiresTypedConfirm: critical && !emailDelivery,
      confirmPhrase: critical ? destructiveConfirmPhrase(targetName) : null,
    };
  }
  function buildPreview(
    action: DestructiveAction,
    householdId: string,
    rawTargets: string[],
  ): DestructivePreview {
    if (!isDestructiveAction(action)) throw new ValidationError('action', 'invalid');
    const h = household(householdId);
    const emptyCounts = {
      transactions: 0,
      transfers: 0,
      members: 0,
      contributions: 0,
      receipts: 0,
    };
    const base = {
      action,
      householdId,
      householdName: h.name,
      emailMasked: maskEmail('max@test.local'),
      lastMember: false,
    };
    if (action === 'delete_household') {
      const mem = members.get(householdId) ?? [];
      const tx = transactions.filter((t) => t.householdId === householdId && t.deletedAt === null);
      const tr = transfers.filter((t) => t.householdId === householdId && t.deletedAt === null);
      const recs = receipts.filter(
        (r) => r.householdId === householdId && r.status !== 'discarded',
      );
      return {
        ...base,
        targetIds: [householdId],
        targetName: h.name,
        ...confirmFlags(true, h.name),
        counts: {
          ...emptyCounts,
          members: mem.length,
          transactions: tx.length,
          transfers: tr.length,
          receipts: recs.length,
        },
      };
    }
    if (action === 'archive_account') {
      const acc = accounts.find((a) => a.id === rawTargets[0] && a.householdId === householdId);
      if (!acc) throw new NotFoundError('Account not found');
      const txN = transactions.filter((t) => t.accountId === acc.id && t.deletedAt === null).length;
      const trN = transfers.filter(
        (t) => t.deletedAt === null && (t.fromAccountId === acc.id || t.toAccountId === acc.id),
      ).length;
      return {
        ...base,
        targetIds: [acc.id],
        targetName: acc.name,
        ...confirmFlags(txN > 0 || trN > 0, acc.name),
        counts: { ...emptyCounts, transactions: txN, transfers: trN },
      };
    }
    if (action === 'delete_transactions_bulk') {
      const list = rawTargets.map((tid) => {
        const t = transactions.find(
          (x) => x.id === tid && x.householdId === householdId && x.deletedAt === null,
        );
        if (!t) throw new NotFoundError('Transaction not found');
        return t;
      });
      return {
        ...base,
        targetIds: list.map((t) => t.id),
        targetName: null,
        ...confirmFlags(true, null),
        counts: { ...emptyCounts, transactions: list.length },
      };
    }
    if (action === 'remove_member') {
      const uid = rawTargets[0];
      if (!uid) throw new ValidationError('targets', 'invalid');
      const mem = (members.get(householdId) ?? []).find((m) => m.userId === uid);
      if (!mem) throw new NotFoundError('Member not found');
      const others = (members.get(householdId) ?? []).filter((m) => m.userId !== uid);
      return {
        ...base,
        targetIds: [uid],
        targetName: mem.displayName,
        ...confirmFlags(true, mem.displayName),
        lastMember: others.length === 0,
        counts: { ...emptyCounts, members: others.length + 1 },
      };
    }
    if (action === 'delete_goal') {
      const gid = rawTargets[0];
      if (!gid) throw new ValidationError('targets', 'invalid');
      const g = planning.inspectGoal(gid);
      if (g.householdId !== householdId) throw new NotFoundError('Goal not found');
      return {
        ...base,
        targetIds: [g.id],
        targetName: g.name,
        ...confirmFlags(g.contributions > 0, g.name),
        counts: { ...emptyCounts, contributions: g.contributions },
      };
    }
    const recs = receipts.filter((r) => r.householdId === householdId && r.status !== 'discarded');
    return {
      ...base,
      targetIds: [householdId],
      targetName: h.name,
      ...confirmFlags(recs.length > 0, h.name),
      counts: { ...emptyCounts, receipts: recs.length },
    };
  }
  function performDestructive(
    action: DestructiveAction,
    householdId: string,
    targets: string[],
  ): DestructiveExecuteResult {
    if (action === 'delete_household') {
      void repo.deleteHousehold(householdId);
      return { ok: true, action };
    }
    if (action === 'archive_account') {
      const a = accounts.find((x) => x.id === targets[0]);
      if (!a) throw new NotFoundError();
      accounts[accounts.indexOf(a)] = { ...a, archived: true, isActive: false };
      return { ok: true, action };
    }
    if (action === 'delete_transactions_bulk') {
      let n = 0;
      for (const tid of targets) {
        const t = transactions.find((x) => x.id === tid && x.deletedAt === null);
        if (!t) throw new NotFoundError();
        transactions[transactions.indexOf(t)] = { ...t, deletedAt: new Date().toISOString() };
        n += 1;
      }
      return { ok: true, action, deleted: n };
    }
    if (action === 'remove_member') {
      const list = members.get(householdId) ?? [];
      const others = list.filter((m) => m.userId !== targets[0]);
      if (others.length === 0) {
        void repo.deleteHousehold(householdId);
        return { ok: true, action, householdDeleted: true };
      }
      members.set(householdId, others);
      return { ok: true, action, householdDeleted: false };
    }
    if (action === 'delete_goal') {
      const goalId = targets[0];
      if (!goalId) throw new NotFoundError();
      void planning.deleteGoalConfirmed(goalId);
      return { ok: true, action };
    }
    const paths: string[] = [];
    let n = 0;
    for (const r of [...receipts]) {
      if (r.householdId !== householdId || r.status === 'discarded') continue;
      if (r.storagePath) paths.push(r.storagePath);
      receipts[receipts.indexOf(r)] = { ...r, status: 'discarded' };
      n += 1;
      for (const t of transactions.filter((x) => x.receiptId === r.id && x.deletedAt === null))
        transactions[transactions.indexOf(t)] = { ...t, deletedAt: new Date().toISOString() };
    }
    return { ok: true, action, deleted: n, storagePaths: paths };
  }

  function priceTransfer(
    from: Account,
    to: Account,
    fromMinor: bigint,
    toMinor: bigint | null,
    rate: string | null,
  ): { toMinor: bigint; rate: string | null } {
    if (from.currency === to.currency) return { toMinor: fromMinor, rate: null };
    if (toMinor !== null) return { toMinor, rate: String(Number(toMinor) / Number(fromMinor)) };
    const r = rate ?? seed.fxRates?.[`${from.currency}/${to.currency}`];
    if (!r) throw new FxRateMissingError();
    return {
      toMinor: baseAmount(
        { amountMinor: fromMinor, currency: from.currency, fxRate: r },
        to.currency,
      ).baseMinor,
      rate: r,
    };
  }

  function replaceTransfer(t: Transfer, next: Transfer): Transfer {
    const list = transferHistory.get(t.id) ?? [];
    list.push(t);
    transferHistory.set(t.id, list);
    transfers[transfers.indexOf(t)] = next;
    actions.push({ entityType: 'transfer', entityId: t.id });
    return next;
  }

  return Object.assign(repo, {
    planning,
    scheduleRecurring: () => planning.scheduleRecurring(),
    households,
    accounts,
    categories,
    transactions,
    transfers,
    budgets,
    budgetLimits,
    categoryRules,
    receipts,
    receiptImages,
    confirmMailbox,
    setDestructiveEmailDelivery(enabled: boolean) {
      emailDelivery = enabled;
    },
    recordAiCost(householdId: string, costUsd: number) {
      aiCosts.push({ householdId, costUsd });
    },
    /** Тестовий хелпер: імітує споживання токена ботом. */
    linkTelegram(token: string, username: string | null) {
      if (!telegramTokens.delete(token)) throw new NotFoundError('Link token is invalid');
      telegramLink = { id: id('tg'), username, linkedAt: new Date().toISOString() };
    },
  });
}
