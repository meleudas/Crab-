import {
  type Account,
  type Budget,
  type BudgetState,
  type Category,
  type CategoryRule,
  ConfirmationError,
  ConflictError,
  type CurrencyCode,
  type DestructiveAction,
  type DestructiveChallenge,
  type DestructiveExecuteResult,
  type DestructivePreview,
  isDestructiveAction,
  type Database,
  DomainError,
  type FinanceRepository,
  ForbiddenError,
  FxRateMissingError,
  type Household,
  type Json,
  type LocalDate,
  type Receipt,
  type ReceiptItemCategorySource,
  type ReceiptReviewField,
  type ReceiptStatus,
  NotFoundError,
  type Tables,
  type Transaction,
  type Transfer,
  UndoConflictError,
  UndoExpiredError,
  ValidationError,
  assertCurrencyCode,
  householdSettings,
  money,
} from '@crab/core';
import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdvisor } from './advisor.js';
import { createSupabaseAnalytics } from './analytics.js';
import { createSupabasePlanning } from './planning.js';

export type CrabSupabaseClient = SupabaseClient<Database>;

type TxRow = Tables<'transactions'>;
type TransferRow = Tables<'transfers'>;

/** PG/PostgREST помилка → доменна. Невідомі коди лишаються DomainError('DB', …). */
export function mapPostgrestError(error: PostgrestError): DomainError {
  const { code, hint, message } = error;
  if (hint === 'fx_rate_missing') return new FxRateMissingError(message);
  if (hint === 'undo_expired') return new UndoExpiredError(message);
  if (hint === 'undo_conflict' || code === '40001') return new UndoConflictError(message);
  const confirm = confirmationFromHint(hint, message);
  if (confirm) return confirm;
  switch (code) {
    case 'P0002':
    case 'PGRST116':
      return new NotFoundError(message);
    case '42501':
      return new ForbiddenError(message);
    case '23505':
    case '55000':
      return new ConflictError(message);
    case '23514':
    case '23502':
    case '22023':
    case '22P02':
    case '22003':
      return new ValidationError('db', code, message);
    default:
      return new DomainError('DB', `${code}: ${message}`);
  }
}

function toRule(r: {
  id: string;
  household_id: string;
  pattern: string;
  category_id: string;
  hits: number;
  updated_at: string;
}): CategoryRule {
  return {
    id: r.id,
    householdId: r.household_id,
    pattern: r.pattern,
    categoryId: r.category_id,
    hits: r.hits,
    updatedAt: r.updated_at,
  };
}

/** SQL NULL для аргументу RPC: генератор типів не знає, що аргумент може бути null. */
const SQL_NULL = null as unknown as string;

function confirmationFromHint(hint: string | undefined, message: string): ConfirmationError | null {
  switch (hint) {
    case 'confirmation_required':
      return new ConfirmationError('required', message);
    case 'confirmation_invalid':
      return new ConfirmationError('invalid', message);
    case 'confirmation_expired':
      return new ConfirmationError('expired', message);
    case 'confirmation_used':
      return new ConfirmationError('used', message);
    case 'confirmation_locked':
      return new ConfirmationError('locked', message);
    case 'confirmation_cooldown':
      return new ConfirmationError('cooldown', message);
    case 'confirmation_rate':
      return new ConfirmationError('rate', message);
    case 'confirmation_no_email':
      return new ConfirmationError('no_email', message);
    case 'confirmation_mismatch':
      return new ConfirmationError('mismatch', message);
    default:
      return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function parsePreview(raw: unknown): DestructivePreview {
  const o = asRecord(raw);
  const counts = asRecord(o.counts);
  const action = asString(o.action);
  if (!isDestructiveAction(action)) throw new ValidationError('action', 'invalid');
  const targets = Array.isArray(o.target_ids) ? o.target_ids.map(String) : [];
  return {
    action,
    householdId: asString(o.household_id),
    householdName: asString(o.household_name),
    targetIds: targets,
    targetName: o.target_name == null ? null : asString(o.target_name),
    emailMasked: asString(o.email_masked),
    requiresEmail: Boolean(o.requires_email),
    requiresTypedConfirm: Boolean(o.requires_typed_confirm),
    confirmPhrase: o.confirm_phrase == null ? null : asString(o.confirm_phrase),
    lastMember: Boolean(o.last_member),
    counts: {
      transactions: Number(counts.transactions ?? 0),
      transfers: Number(counts.transfers ?? 0),
      members: Number(counts.members ?? 0),
      contributions: Number(counts.contributions ?? 0),
      receipts: Number(counts.receipts ?? 0),
    },
  };
}

function parseExecuteResult(raw: unknown, fallback: DestructiveAction): DestructiveExecuteResult {
  const o = asRecord(raw);
  if (o.ok === false) {
    const message = asString(o.error, 'confirmation failed');
    throw (
      confirmationFromHint(typeof o.hint === 'string' ? o.hint : undefined, message) ??
      new DomainError('CONFIRMATION', message)
    );
  }
  const action = isDestructiveAction(asString(o.action))
    ? (o.action as DestructiveAction)
    : fallback;
  const result: DestructiveExecuteResult = { ok: o.ok !== false, action };
  const extra: {
    deleted?: number;
    householdDeleted?: boolean;
    storagePaths?: readonly string[];
  } = {};
  if (o.deleted !== undefined) extra.deleted = Number(o.deleted);
  if (o.household_deleted !== undefined) extra.householdDeleted = Boolean(o.household_deleted);
  if (Array.isArray(o.storage_paths)) extra.storagePaths = o.storage_paths.map(String);
  return { ...result, ...extra };
}

function unwrap<T>(result: { data: T; error: PostgrestError | null }): NonNullable<T> {
  if (result.error) throw mapPostgrestError(result.error);
  if (result.data === null || result.data === undefined) throw new NotFoundError();
  return result.data;
}

function check(result: { error: PostgrestError | null }): void {
  if (result.error) throw mapPostgrestError(result.error);
}

/** bigint → JSON-число для PostgREST (гроші безпечні до 2^53). */
function toDbMinor(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new ValidationError('amount', 'too_large');
  return n;
}

function fromDbMinor(value: number | string): bigint {
  return BigInt(value);
}

const PAGE_SIZE = 1000;

/** Читає сторінками по PAGE_SIZE, доки не набере `limit` або сторінка не виявиться неповною. */
async function pages<T>(
  limit: number,
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; offset < limit; offset += PAGE_SIZE) {
    const size = Math.min(PAGE_SIZE, limit - offset);
    const page = unwrap(await fetchPage(offset, offset + size - 1));
    out.push(...page);
    if (page.length < size) break;
  }
  return out;
}

const TX_COLUMNS =
  'id, household_id, account_id, type, amount_minor, currency, base_amount_minor, fx_rate, occurred_at, local_date, category_id, merchant, note, is_shared, user_id, source, receipt_id, deleted_at';

function toTransaction(
  row:
    | TxRow
    | Omit<
        TxRow,
        | 'created_at'
        | 'updated_at'
        | 'idempotency_key'
        | 'raw_input'
        | 'fx_rate_date'
        | 'fx_rate_source'
      >,
  base: CurrencyCode,
): Transaction {
  const currency = assertCurrencyCode(row.currency);
  return {
    id: row.id,
    householdId: row.household_id,
    accountId: row.account_id,
    type: row.type,
    amount: money(fromDbMinor(row.amount_minor), currency),
    baseAmount: money(fromDbMinor(row.base_amount_minor), base),
    // numeric → number у JSON; для показу курсу точності double достатньо, розрахунки — у БД.
    fxRate: row.fx_rate === null ? null : String(row.fx_rate),
    occurredAt: row.occurred_at,
    localDate: row.local_date as LocalDate,
    categoryId: row.category_id,
    merchant: row.merchant,
    note: row.note,
    isShared: row.is_shared,
    userId: row.user_id,
    source: row.source,
    receiptId: row.receipt_id,
    deletedAt: row.deleted_at,
  };
}

type ReceiptRow = Tables<'receipts'>;
type ReceiptItemRow = Tables<'receipt_items'>;
const RECEIPT_REVIEW = new Set<string>(['merchant', 'date', 'total', 'items']);
const ITEM_SOURCES = new Set<string>(['rule', 'ai', 'keywords', 'user']);

function toReceipt(row: ReceiptRow, items: readonly ReceiptItemRow[], base: CurrencyCode): Receipt {
  const currency = row.currency ? assertCurrencyCode(row.currency) : base;
  return {
    id: row.id,
    householdId: row.household_id,
    userId: row.user_id,
    isShared: row.is_shared,
    status: row.status as ReceiptStatus,
    storagePath: row.storage_path,
    imageHash: row.image_hash,
    source: row.source === 'web' ? 'web' : 'telegram',
    merchant: row.merchant,
    total: row.total_minor === null ? null : money(fromDbMinor(row.total_minor), currency),
    purchasedOn: row.purchased_on as LocalDate | null,
    fiscalNumber: row.fiscal_number,
    confidence: row.confidence,
    review: row.review.filter((f): f is ReceiptReviewField => RECEIPT_REVIEW.has(f)),
    accountId: row.account_id,
    createdAt: row.created_at,
    savedAt: row.saved_at,
    items: [...items]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({
        id: i.id,
        position: i.position,
        name: i.name,
        quantity: i.quantity,
        amount: money(fromDbMinor(i.amount_minor), currency),
        categoryId: i.category_id,
        categorySource:
          i.category_source && ITEM_SOURCES.has(i.category_source)
            ? (i.category_source as ReceiptItemCategorySource)
            : null,
        needsReview: i.needs_review,
      })),
  };
}

const RECEIPTS_BUCKET = 'receipts';

function toAccount(row: Tables<'accounts'>): Account {
  const currency = assertCurrencyCode(row.currency);
  return {
    id: row.id,
    householdId: row.household_id,
    name: row.name,
    type: row.type,
    currency,
    openingBalance: money(fromDbMinor(row.opening_balance_minor), currency),
    isActive: row.is_active,
    sortOrder: row.sort_order,
    archived: row.deleted_at !== null,
  };
}

function toCategory(row: Tables<'categories'>): Category {
  return {
    id: row.id,
    householdId: row.household_id,
    parentId: row.parent_id,
    kind: row.kind,
    name: row.name,
    icon: row.icon,
    isSystem: row.is_system,
    sortOrder: row.sort_order,
    archived: row.deleted_at !== null,
  };
}

function toTransfer(row: TransferRow, from: CurrencyCode, to: CurrencyCode): Transfer {
  return {
    id: row.id,
    householdId: row.household_id,
    fromAccountId: row.from_account_id,
    toAccountId: row.to_account_id,
    fromAmount: money(fromDbMinor(row.from_amount_minor), from),
    toAmount: money(fromDbMinor(row.to_amount_minor), to),
    fxRate: row.fx_rate === null ? null : String(row.fx_rate),
    fxRateSource: row.fx_rate_source,
    occurredAt: row.occurred_at,
    localDate: row.local_date as LocalDate,
    note: row.note,
    userId: row.user_id,
    source: row.source,
    deletedAt: row.deleted_at,
  };
}

function toBudget(row: Tables<'budgets'>): Budget {
  return {
    id: row.id,
    householdId: row.household_id,
    categoryId: row.category_id,
    warnPct: row.warn_pct,
  };
}

const BUDGET_STATES: readonly string[] = ['ok', 'warning', 'exceeded'] satisfies BudgetState[];
function toBudgetState(value: string): BudgetState {
  if (!BUDGET_STATES.includes(value)) throw new DomainError('DB', `unknown budget status ${value}`);
  return value as BudgetState;
}

/**
 * FinanceRepository поверх Supabase. Працює з правами поточного користувача (RLS):
 * web — anon key + сесія, бот — сесія від імені привʼязаного користувача.
 */
export function createSupabaseFinanceRepository(client: CrabSupabaseClient): FinanceRepository {
  // Базова валюта household потрібна для baseAmount; кешуємо на час життя репозиторію.
  const baseCurrency = new Map<string, CurrencyCode>();
  async function baseOf(householdId: string): Promise<CurrencyCode> {
    const cached = baseCurrency.get(householdId);
    if (cached) return cached;
    const row = unwrap(
      await client.from('households').select('base_currency').eq('id', householdId).maybeSingle(),
    );
    const code = assertCurrencyCode(row.base_currency);
    baseCurrency.set(householdId, code);
    return code;
  }
  async function tx(row: TxRow): Promise<Transaction> {
    return toTransaction(row, await baseOf(row.household_id));
  }
  // Валюта рахунку незмінна після створення — кешуємо для переказів.
  const accountCurrency = new Map<string, CurrencyCode>();
  async function currencyOf(accountId: string): Promise<CurrencyCode> {
    const cached = accountCurrency.get(accountId);
    if (cached) return cached;
    const row = unwrap(
      await client.from('accounts').select('currency').eq('id', accountId).maybeSingle(),
    );
    const code = assertCurrencyCode(row.currency);
    accountCurrency.set(accountId, code);
    return code;
  }
  async function transfer(row: TransferRow): Promise<Transfer> {
    return toTransfer(
      row,
      await currencyOf(row.from_account_id),
      await currencyOf(row.to_account_id),
    );
  }

  return {
    ...createSupabasePlanning(client, { unwrap, check, toDbMinor, tx }),
    ...createSupabaseAnalytics(client, { unwrap }),
    ...createSupabaseAdvisor(client, { unwrap, check }),
    async listHouseholds(): Promise<Household[]> {
      const rows = unwrap(await client.rpc('my_households'));
      return rows.map((r) => {
        const settings = householdSettings({
          baseCurrency: r.base_currency,
          timeZone: r.time_zone,
          monthStartDay: r.month_start_day,
        });
        baseCurrency.set(r.household_id, settings.baseCurrency);
        return {
          id: r.household_id,
          name: r.name,
          role: r.role,
          settings,
          locale: r.locale === 'en' ? 'en' : 'uk',
          // типи генератора вважають колонки RETURNS TABLE не-null; насправді deleted_at nullable
          deletedAt: r.deleted_at,
          isCurrent: r.is_current,
        };
      });
    },

    async createHousehold(input) {
      return unwrap(
        await client.rpc('create_household', {
          p_name: input.name,
          p_display_name: input.displayName,
          p_base_currency: input.baseCurrency,
          p_time_zone: input.timeZone,
          p_locale: input.locale,
          p_month_start_day: input.monthStartDay,
        }),
      );
    },

    async updateHousehold(id, patch) {
      const update: Database['public']['Tables']['households']['Update'] = {};
      if (patch.name !== undefined) update.name = patch.name;
      if (patch.timeZone !== undefined) update.time_zone = patch.timeZone;
      if (patch.locale !== undefined) update.locale = patch.locale;
      if (patch.monthStartDay !== undefined) update.month_start_day = patch.monthStartDay;
      const result = await client.from('households').update(update).eq('id', id).select('id');
      if (unwrap(result).length === 0)
        throw new ForbiddenError('Only an owner can change settings');
    },

    async setCurrentHousehold(id) {
      check(await client.rpc('set_current_household', { p_household_id: id }));
    },
    async deleteHousehold(id) {
      check(await client.rpc('delete_household', { p_household_id: id }));
    },
    async restoreHousehold(id) {
      check(await client.rpc('restore_household', { p_household_id: id }));
    },
    async createInvite(householdId) {
      const [row] = unwrap(
        await client.rpc('create_household_invite', { p_household_id: householdId }),
      );
      if (!row) throw new NotFoundError();
      return { token: row.token, expiresAt: row.expires_at };
    },
    async acceptInvite(token, displayName) {
      return unwrap(
        await client.rpc('accept_household_invite', {
          p_token: token,
          p_display_name: displayName,
        }),
      );
    },
    async listMembers(householdId) {
      const rows = unwrap(
        await client
          .from('profiles')
          .select('user_id, display_name, role')
          .eq('household_id', householdId)
          .order('created_at'),
      );
      return rows.map((r) => ({ userId: r.user_id, displayName: r.display_name, role: r.role }));
    },
    async memberSettings(householdId) {
      const rows = unwrap(await client.rpc('my_member_settings', { p_household_id: householdId }));
      const row = rows[0];
      if (!row) throw new ForbiddenError('Not a member of this household');
      return {
        role: row.role,
        displayName: row.display_name,
        // генератор типів вважає колонки RETURNS TABLE не-null; насправді може бути null
        defaultAccountId: row.default_account_id,
        budgetAlerts: row.notify_budget_telegram,
        recurringReminders: row.notify_recurring_telegram,
        weeklyDigest: row.notify_digest_telegram,
      };
    },
    async setMyDisplayName(householdId, displayName) {
      // RLS дозволяє owner-у правити й чужі профілі — тож явно обмежуємося своїм рядком.
      const { data, error } = await client.auth.getUser();
      if (error) throw new ForbiddenError('Not signed in');
      const rows = unwrap(
        await client
          .from('profiles')
          .update({ display_name: displayName })
          .eq('household_id', householdId)
          .eq('user_id', data.user.id)
          .select('id'),
      );
      if (rows.length === 0) throw new ForbiddenError('Not a member of this household');
    },
    async setBudgetNotifications(householdId, enabled) {
      check(
        await client.rpc('set_budget_notifications', {
          p_household_id: householdId,
          p_enabled: enabled,
        }),
      );
    },
    async setDefaultAccount(householdId, accountId) {
      check(
        await client.rpc('set_default_account', {
          p_household_id: householdId,
          p_account_id: accountId ?? SQL_NULL,
        }),
      );
    },
    async createTelegramLinkToken(householdId) {
      const rows = unwrap(
        await client.rpc('create_telegram_link_token', { p_household_id: householdId }),
      );
      const row = rows[0];
      if (!row) throw new NotFoundError();
      return { token: row.token, expiresAt: row.expires_at };
    },
    async getTelegramLink() {
      const result = await client
        .from('telegram_links')
        .select('id, telegram_username, verified_at')
        .eq('status', 'active')
        .maybeSingle();
      if (result.error) throw mapPostgrestError(result.error);
      if (!result.data) return null;
      return {
        id: result.data.id,
        username: result.data.telegram_username,
        linkedAt: result.data.verified_at,
      };
    },
    async revokeTelegramLink(id) {
      unwrap(
        await client
          .from('telegram_links')
          .update({ status: 'revoked', revoked_at: new Date().toISOString() })
          .eq('id', id)
          .select('id')
          .single(),
      );
    },

    async listAccounts(householdId) {
      const rows = unwrap(
        await client
          .from('accounts')
          .select('*')
          .eq('household_id', householdId)
          .order('sort_order')
          .order('name'),
      );
      return rows.map(toAccount);
    },
    async accountValuations(householdId, on) {
      const rows = unwrap(
        await client.rpc('account_valuations', {
          p_household_id: householdId,
          ...(on ? { p_on: on } : {}),
        }),
      );
      // Генератор типів не знає про null у RETURNS TABLE — описуємо рядок явно.
      interface ValuationRow {
        account_id: string;
        balance_minor: number;
        base_balance_minor: number | null;
        fx_rate: number | null;
        fx_rate_source: 'nbu' | 'manual' | null;
        fx_rate_date: string | null;
      }
      return (rows as ValuationRow[]).map((r) => ({
        accountId: r.account_id,
        balanceMinor: fromDbMinor(r.balance_minor),
        baseBalanceMinor: r.base_balance_minor === null ? null : fromDbMinor(r.base_balance_minor),
        fxRate: r.fx_rate === null ? null : String(r.fx_rate),
        fxRateSource: r.fx_rate_source,
        fxRateDate: r.fx_rate_date as LocalDate | null,
      }));
    },
    async createAccount(input) {
      const row = unwrap(
        await client
          .from('accounts')
          .insert({
            household_id: input.householdId,
            name: input.name,
            type: input.type,
            currency: input.currency,
            opening_balance_minor: toDbMinor(input.openingBalanceMinor),
            sort_order: input.sortOrder,
          })
          .select('*')
          .single(),
      );
      return toAccount(row);
    },
    async updateAccount(id, patch) {
      const update: Database['public']['Tables']['accounts']['Update'] = {};
      if (patch.name !== undefined) update.name = patch.name;
      if (patch.type !== undefined) update.type = patch.type;
      if (patch.openingBalanceMinor !== undefined)
        update.opening_balance_minor = toDbMinor(patch.openingBalanceMinor);
      if (patch.isActive !== undefined) update.is_active = patch.isActive;
      if (patch.sortOrder !== undefined) update.sort_order = patch.sortOrder;
      if (patch.archived !== undefined)
        update.deleted_at = patch.archived ? new Date().toISOString() : null;
      return toAccount(
        unwrap(await client.from('accounts').update(update).eq('id', id).select('*').single()),
      );
    },

    async listCategories(householdId) {
      const rows = unwrap(
        await client
          .from('categories')
          .select('*')
          .eq('household_id', householdId)
          .order('sort_order')
          .order('name'),
      );
      return rows.map(toCategory);
    },
    async createCategory(input) {
      const row = unwrap(
        await client
          .from('categories')
          .insert({
            household_id: input.householdId,
            parent_id: input.parentId,
            kind: input.kind,
            name: input.name,
            icon: input.icon,
            sort_order: 100,
          })
          .select('*')
          .single(),
      );
      return toCategory(row);
    },
    async updateCategory(id, patch) {
      const update: Database['public']['Tables']['categories']['Update'] = {};
      if (patch.name !== undefined) update.name = patch.name;
      if (patch.icon !== undefined) update.icon = patch.icon;
      if (patch.archived !== undefined)
        update.deleted_at = patch.archived ? new Date().toISOString() : null;
      return toCategory(
        unwrap(await client.from('categories').update(update).eq('id', id).select('*').single()),
      );
    },

    async listCategoryRules(householdId) {
      const rows = unwrap(
        await client
          .from('merchant_rules')
          .select('id, household_id, pattern, category_id, hits, updated_at')
          .eq('household_id', householdId)
          .order('updated_at', { ascending: false }),
      );
      return rows.map(toRule);
    },
    async learnCategoryRule(householdId, pattern, categoryId) {
      return toRule(
        unwrap(
          await client
            .rpc('learn_merchant_rule', {
              p_household_id: householdId,
              p_pattern: pattern,
              p_category_id: categoryId,
            })
            .single(),
        ),
      );
    },
    async deleteCategoryRule(id) {
      check(await client.from('merchant_rules').delete().eq('id', id));
    },
    async touchCategoryRule(id) {
      check(await client.rpc('touch_merchant_rule', { p_rule_id: id }));
    },

    async getTransaction(id) {
      const result = await client.from('transactions').select('*').eq('id', id).maybeSingle();
      check(result);
      return result.data ? tx(result.data) : null;
    },
    async listTransactions(filter) {
      const build = () => {
        let q = client
          .from('transactions')
          .select(TX_COLUMNS)
          .eq('household_id', filter.householdId)
          .is('deleted_at', null)
          .gte('local_date', filter.from)
          .lt('local_date', filter.to);
        if (filter.accountId) q = q.eq('account_id', filter.accountId);
        if (filter.categoryIds) q = q.in('category_id', [...filter.categoryIds]);
        if (filter.isShared !== undefined) q = q.eq('is_shared', filter.isShared);
        if (filter.type) q = q.eq('type', filter.type);
        if (filter.userId) q = q.eq('user_id', filter.userId);
        return q
          .order('local_date', { ascending: false })
          .order('occurred_at', { ascending: false })
          .order('id', { ascending: true });
      };
      // PostgREST віддає до 1000 рядків за запит (max_rows) — більші вибірки (експорт) сторінками.
      const limit = filter.limit ?? 1000;
      const rows = await pages(limit, (from, to) => build().range(from, to));
      const base = await baseOf(filter.householdId);
      return rows.map((r) => toTransaction(r, base));
    },
    async createTransaction(input) {
      const row = unwrap(
        await client
          .rpc('create_transaction', {
            p_household_id: input.householdId,
            p_account_id: input.accountId,
            p_type: input.type,
            p_amount_minor: toDbMinor(input.amountMinor),
            p_occurred_at: input.occurredAt,
            p_local_date: input.localDate,
            ...(input.categoryId ? { p_category_id: input.categoryId } : {}),
            ...(input.merchant ? { p_merchant: input.merchant } : {}),
            ...(input.note ? { p_note: input.note } : {}),
            p_is_shared: input.isShared,
            p_source: input.source,
            ...(input.rawInput ? { p_raw_input: input.rawInput } : {}),
            ...(input.idempotencyKey ? { p_idempotency_key: input.idempotencyKey } : {}),
            // курс — десятковий рядок; PostgREST сам приведе його до numeric без втрати точності
            ...(input.fxRate
              ? {
                  p_fx_rate: input.fxRate as unknown as number,
                  p_fx_rate_source: 'manual' as const,
                }
              : {}),
          })
          .single(),
      );
      return tx(row);
    },
    async updateTransaction(id, patch) {
      const body: Record<string, string | number | boolean | null> = {};
      if (patch.accountId !== undefined) body.account_id = patch.accountId;
      if (patch.type !== undefined) body.type = patch.type;
      if (patch.amountMinor !== undefined) body.amount_minor = toDbMinor(patch.amountMinor);
      if (patch.occurredAt !== undefined) body.occurred_at = patch.occurredAt;
      if (patch.localDate !== undefined) body.local_date = patch.localDate;
      if (patch.categoryId !== undefined) body.category_id = patch.categoryId;
      if (patch.merchant !== undefined) body.merchant = patch.merchant;
      if (patch.note !== undefined) body.note = patch.note;
      if (patch.isShared !== undefined) body.is_shared = patch.isShared;
      if (patch.fxRate !== undefined) {
        body.fx_rate = patch.fxRate;
        body.fx_rate_source = 'manual';
      }
      return tx(
        unwrap(
          await client.rpc('update_transaction', { p_transaction_id: id, p_patch: body }).single(),
        ),
      );
    },
    async deleteTransaction(id) {
      return tx(unwrap(await client.rpc('delete_transaction', { p_transaction_id: id }).single()));
    },
    async undoTransaction(id) {
      return tx(unwrap(await client.rpc('undo_transaction', { p_transaction_id: id }).single()));
    },
    async undoLastEntry(householdId) {
      const rows = unwrap(await client.rpc('undo_last_entry', { p_household_id: householdId }));
      const row = rows[0];
      if (!row) throw new NotFoundError('Nothing to undo');
      return {
        entityType:
          row.entity_type === 'transfers'
            ? 'transfer'
            : row.entity_type === 'receipts'
              ? 'receipt'
              : 'transaction',
        entityId: row.entity_id,
      };
    },
    async undoLastAction(householdId) {
      return tx(
        unwrap(await client.rpc('undo_last_action', { p_household_id: householdId }).single()),
      );
    },

    // ---------- чеки (фаза 6) ----------
    async createReceipt(input) {
      const row = unwrap(
        await client.rpc('create_receipt', {
          p_household_id: input.householdId,
          p_image_hash: input.imageHash,
          p_mime_type: input.mimeType,
          p_is_shared: input.isShared,
          p_source: input.source,
        }),
      );
      return toReceipt(row, [], await baseOf(row.household_id));
    },
    async uploadReceiptImage(path, data, mimeType) {
      const { error } = await client.storage
        .from(RECEIPTS_BUCKET)
        .upload(path, new Blob([new Uint8Array(data)], { type: mimeType }), {
          contentType: mimeType,
          upsert: false,
        });
      if (error) throw new DomainError('STORAGE', error.message);
    },
    async receiptImageUrl(path, expiresInSec) {
      const { data, error } = await client.storage
        .from(RECEIPTS_BUCKET)
        .createSignedUrl(path, expiresInSec);
      if (error) throw new NotFoundError(error.message);
      return data.signedUrl;
    },
    async removeReceiptImage(path) {
      const { error } = await client.storage.from(RECEIPTS_BUCKET).remove([path]);
      if (error) throw new DomainError('STORAGE', error.message);
    },
    async setReceiptParse(receiptId, parse) {
      const row = unwrap(
        await client.rpc('set_receipt_parse', {
          p_receipt_id: receiptId,
          p_status: parse.status,
          p_merchant: parse.merchant ?? SQL_NULL,
          p_total_minor:
            parse.totalMinor === null
              ? (SQL_NULL as unknown as number)
              : toDbMinor(parse.totalMinor),
          p_currency: parse.currency ?? SQL_NULL,
          p_purchased_on: parse.purchasedOn ?? SQL_NULL,
          p_fiscal_number: parse.fiscalNumber ?? SQL_NULL,
          p_confidence: parse.confidence ?? (SQL_NULL as unknown as number),
          p_review: [...parse.review],
          p_ocr_payload: (parse.ocrPayload ?? null) as Json,
          p_items: parse.items.map((i) => ({
            name: i.name,
            quantity: i.quantity,
            amount_minor: toDbMinor(i.amountMinor),
            category_id: i.categoryId,
            category_source: i.categorySource,
            needs_review: i.needsReview,
          })),
        }),
      );
      const items = unwrap(
        await client.from('receipt_items').select('*').eq('receipt_id', row.id).order('position'),
      );
      return toReceipt(row, items, await baseOf(row.household_id));
    },
    async getReceipt(id) {
      const result = await client
        .from('receipts')
        .select('*, receipt_items(*)')
        .eq('id', id)
        .maybeSingle();
      check(result);
      if (!result.data) return null;
      const { receipt_items: items, ...row } = result.data;
      return toReceipt(row, items, await baseOf(row.household_id));
    },
    async listReceipts(householdId, limit) {
      const rows = unwrap(
        await client
          .from('receipts')
          .select('*, receipt_items(*)')
          .eq('household_id', householdId)
          .order('created_at', { ascending: false })
          .limit(limit),
      );
      const base = await baseOf(householdId);
      return rows.map(({ receipt_items: items, ...row }) => toReceipt(row, items, base));
    },
    async findSimilarReceipts(receiptId) {
      const rows = unwrap(await client.rpc('find_similar_receipts', { p_receipt_id: receiptId }));
      return rows.map((r) => ({
        id: r.id,
        merchant: r.merchant,
        total:
          (r.total_minor as number | null) === null || !r.currency
            ? null
            : money(fromDbMinor(r.total_minor), assertCurrencyCode(r.currency)),
        purchasedOn: r.purchased_on as LocalDate | null,
        savedAt: r.saved_at,
        match: r.match === 'image' ? ('image' as const) : ('details' as const),
      }));
    },
    async confirmReceipt(input) {
      const rows = unwrap(
        await client.rpc('confirm_receipt', {
          p_receipt_id: input.receiptId,
          p_account_id: input.accountId,
          p_items: input.items.map((i) => ({ id: i.id, category_id: i.categoryId })),
          p_total_minor:
            input.totalMinor === null
              ? (SQL_NULL as unknown as number)
              : toDbMinor(input.totalMinor),
          p_purchased_on: input.purchasedOn ?? SQL_NULL,
          p_merchant: input.merchant ?? SQL_NULL,
        }),
      );
      return Promise.all(rows.map((r) => tx(r)));
    },
    async discardReceipt(id) {
      const result = await client.rpc('discard_receipt', { p_receipt_id: id });
      check(result);
      return result.data ?? null;
    },
    async transactionsOfReceipt(receiptId) {
      const rows = unwrap(
        await client
          .from('transactions')
          .select('*')
          .eq('receipt_id', receiptId)
          .order('created_at'),
      );
      return Promise.all(rows.map((r) => tx(r)));
    },

    async aiUsageToday(householdId) {
      const rows = unwrap(await client.rpc('ai_usage_today', { p_household_id: householdId }));
      const row = rows[0];
      if (!row) throw new NotFoundError('Household not found');
      return {
        spentUsd: row.spent_usd,
        limitUsd: row.limit_usd,
        localDate: row.local_date as LocalDate,
      };
    },
    async setAiDailyLimit(householdId, limitUsd) {
      check(
        await client.rpc('set_ai_daily_limit', {
          p_household_id: householdId,
          p_limit_usd: limitUsd,
        }),
      );
    },
    async consumeRateLimit(householdId, bucket) {
      const rows = unwrap(
        await client.rpc('consume_rate_limit', { p_household_id: householdId, p_bucket: bucket }),
      );
      const row = rows[0];
      if (!row) throw new NotFoundError('Household not found');
      return {
        allowed: row.allowed,
        hits: row.hits,
        limit: row.max_hits,
        retryAfterSec: row.retry_after_sec,
      };
    },
    async getTransfer(id) {
      const result = await client.from('transfers').select('*').eq('id', id).maybeSingle();
      check(result);
      return result.data ? transfer(result.data) : null;
    },
    async listTransfers(filter) {
      const build = () => {
        let q = client
          .from('transfers')
          .select('*')
          .eq('household_id', filter.householdId)
          .is('deleted_at', null)
          .gte('local_date', filter.from)
          .lt('local_date', filter.to);
        if (filter.accountId) {
          q = q.or(`from_account_id.eq.${filter.accountId},to_account_id.eq.${filter.accountId}`);
        }
        return q
          .order('local_date', { ascending: false })
          .order('occurred_at', { ascending: false })
          .order('id', { ascending: true });
      };
      const rows = await pages(50_000, (from, to) => build().range(from, to));
      return Promise.all(rows.map(transfer));
    },
    async createTransfer(input) {
      const row = unwrap(
        await client
          .rpc('create_transfer', {
            p_household_id: input.householdId,
            p_from_account_id: input.fromAccountId,
            p_to_account_id: input.toAccountId,
            p_from_amount_minor: toDbMinor(input.fromAmountMinor),
            ...(input.toAmountMinor !== null
              ? { p_to_amount_minor: toDbMinor(input.toAmountMinor) }
              : {}),
            // десятковий рядок → numeric без втрати точності
            ...(input.fxRate ? { p_fx_rate: input.fxRate as unknown as number } : {}),
            p_occurred_at: input.occurredAt,
            p_local_date: input.localDate,
            ...(input.note ? { p_note: input.note } : {}),
            p_source: input.source,
            ...(input.rawInput ? { p_raw_input: input.rawInput } : {}),
            ...(input.idempotencyKey ? { p_idempotency_key: input.idempotencyKey } : {}),
          })
          .single(),
      );
      return transfer(row);
    },
    async updateTransfer(id, patch) {
      const body: Record<string, string | number | null> = {};
      if (patch.fromAccountId !== undefined) body.from_account_id = patch.fromAccountId;
      if (patch.toAccountId !== undefined) body.to_account_id = patch.toAccountId;
      if (patch.fromAmountMinor !== undefined)
        body.from_amount_minor = toDbMinor(patch.fromAmountMinor);
      if (patch.toAmountMinor !== undefined) body.to_amount_minor = toDbMinor(patch.toAmountMinor);
      if (patch.fxRate !== undefined) body.fx_rate = patch.fxRate;
      if (patch.occurredAt !== undefined) body.occurred_at = patch.occurredAt;
      if (patch.localDate !== undefined) body.local_date = patch.localDate;
      if (patch.note !== undefined) body.note = patch.note;
      return transfer(
        unwrap(await client.rpc('update_transfer', { p_transfer_id: id, p_patch: body }).single()),
      );
    },
    async deleteTransfer(id) {
      return transfer(unwrap(await client.rpc('delete_transfer', { p_transfer_id: id }).single()));
    },
    async undoTransfer(id) {
      return transfer(unwrap(await client.rpc('undo_transfer', { p_transfer_id: id }).single()));
    },

    async listBudgets(householdId) {
      const rows = unwrap(
        await client
          .from('budgets')
          .select('*')
          .eq('household_id', householdId)
          .is('deleted_at', null)
          .order('created_at'),
      );
      return rows.map(toBudget);
    },
    async setBudgetLimit(input) {
      const rows = unwrap(
        await client.rpc('set_budget_limit', {
          p_household_id: input.householdId,
          // null = загальний бюджет
          p_category_id: input.categoryId ?? SQL_NULL,
          p_month: input.month,
          p_amount_minor: toDbMinor(input.amountMinor),
          ...(input.warnPct !== null ? { p_warn_pct: input.warnPct } : {}),
        }),
      );
      const row = rows[0];
      if (!row) throw new NotFoundError('Budget not found');
      return { budgetId: row.budget_id, warnPct: row.warn_pct };
    },
    async listBudgetLimits(householdId) {
      const rows = unwrap(
        await client
          .from('budget_limits')
          .select('budget_id, month, amount_minor')
          .eq('household_id', householdId)
          .order('month', { ascending: false }),
      );
      return rows.map((r) => ({
        budgetId: r.budget_id,
        month: r.month as LocalDate,
        amountMinor: fromDbMinor(r.amount_minor),
      }));
    },
    async archiveBudget(id) {
      unwrap(
        await client
          .from('budgets')
          .update({ deleted_at: new Date().toISOString() })
          .eq('id', id)
          .select('id')
          .single(),
      );
    },
    async budgetStatus(filter) {
      const rows = unwrap(
        await client.rpc('budget_status', {
          p_household_id: filter.householdId,
          p_from: filter.from,
          p_to: filter.to,
        }),
      );
      return rows.map((r) => ({
        budgetId: r.budget_id,
        categoryId: (r.category_id as string | null) ?? null,
        limitMinor: fromDbMinor(r.amount_minor),
        limitMonth: r.limit_month as LocalDate,
        warnPct: r.warn_pct,
        spentMinor: fromDbMinor(r.spent_minor),
        remainingMinor: fromDbMinor(r.remaining_minor),
        usedPct: r.used_pct,
        status: toBudgetState(r.status),
      }));
    },
    async periodTotals(filter) {
      const rows = unwrap(
        await client.rpc('period_summary', {
          p_household_id: filter.householdId,
          p_from: filter.from,
          p_to: filter.to,
          ...(filter.accountId ? { p_account_id: filter.accountId } : {}),
          ...(filter.isShared !== undefined ? { p_is_shared: filter.isShared } : {}),
        }),
      );
      return rows.map((r) => ({
        type: r.type,
        categoryId: (r.category_id as string | null) ?? null,
        totalMinor: fromDbMinor(r.total_minor),
        count: r.tx_count,
      }));
    },
    async getDestructiveChallenge(confirmationId) {
      const raw = asRecord(
        unwrap(
          await client.rpc('get_destructive_challenge', { p_confirmation_id: confirmationId }),
        ),
      );
      return {
        expiresAt: String(raw.expires_at),
        preview: parsePreview(raw.preview),
      };
    },
    async previewDestructive(input) {
      return parsePreview(
        unwrap(
          await client.rpc('preview_destructive_action', {
            p_action: input.action,
            p_household_id: input.householdId,
            p_targets: [...input.targets],
          }),
        ),
      );
    },
    async requestDestructive(input) {
      const invoked = (await client.functions.invoke('destructive-confirm', {
        body: {
          action: input.action,
          householdId: input.householdId,
          targets: [...input.targets],
        },
      })) as { data: unknown; error: { message: string } | null };
      const { data, error } = invoked;
      if (error) {
        const body = asRecord(data);
        const hinted = confirmationFromHint(
          typeof body.hint === 'string' ? body.hint : undefined,
          error.message,
        );
        throw hinted ?? new DomainError('DB', error.message);
      }
      const body = asRecord(data);
      if (body.error !== undefined) {
        const message = asString(body.error, 'request failed');
        const hinted = confirmationFromHint(
          typeof body.hint === 'string' ? body.hint : undefined,
          message,
        );
        throw hinted ?? new DomainError('DB', message);
      }
      return {
        id: asString(body.id),
        expiresAt: asString(body.expiresAt ?? body.expires_at),
        resendAfter: asString(body.resendAfter ?? body.resend_after),
        preview: parsePreview(body.preview),
      } satisfies DestructiveChallenge;
    },
    async executeDestructive(confirmationId, creds) {
      return parseExecuteResult(
        unwrap(
          await client.rpc('execute_destructive_confirmation', {
            p_confirmation_id: confirmationId,
            p_code: creds.code ?? SQL_NULL,
            p_link_token: creds.linkToken ?? SQL_NULL,
          }),
        ),
        'delete_household',
      );
    },
    async executeDestructiveDirect(input) {
      return parseExecuteResult(
        unwrap(
          await client.rpc('execute_destructive_action', {
            p_action: input.action,
            p_household_id: input.householdId,
            p_targets: [...input.targets],
            ...(input.confirmText !== undefined ? { p_confirm_text: input.confirmText } : {}),
          }),
        ),
        input.action,
      );
    },
  };
}
