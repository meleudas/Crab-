import type { CrabSupabaseClient } from '@crab/supabase';
import { type ReactNode, createContext, useContext } from 'react';

/**
 * Монобанк: підключення через Edge Function «monobank» (токен іде лише на сервер і у Vault),
 * стан підключень, карток, імпорту та можливих дублів веб читає сам під RLS.
 */
export type BankMappingMode = 'skip' | 'link' | 'create';

export interface BankMapping {
  readonly bank_account_id: string;
  readonly mode: BankMappingMode;
  readonly account_id?: string;
  readonly name?: string;
  readonly is_shared?: boolean;
}

export interface BankAccountView {
  readonly id: string;
  readonly externalId: string;
  readonly kind: 'card' | 'jar';
  readonly title: string;
  readonly currency: string | null;
  readonly currencyNumeric: number;
  readonly maskedPan: string | null;
  readonly balanceMinor: number | null;
  readonly accountId: string | null;
  readonly importEnabled: boolean;
  readonly isShared: boolean;
}

export interface BankJobView {
  readonly id: string;
  readonly bankAccountId: string;
  readonly fromAt: string;
  readonly toAt: string;
  readonly cursorAt: string;
  readonly status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  readonly imported: number;
  readonly error: string | null;
}

export interface BankConnectionView {
  readonly id: string;
  readonly userId: string;
  readonly clientName: string | null;
  readonly status: 'pending' | 'active' | 'error' | 'disconnected';
  readonly webhookStatus: 'none' | 'active' | 'error';
  readonly lastEventAt: string | null;
  readonly connectedAt: string | null;
  readonly accounts: readonly BankAccountView[];
  readonly jobs: readonly BankJobView[];
}

export interface BankDuplicateView {
  readonly itemId: string;
  readonly occurredAt: string;
  readonly amountMinor: number;
  readonly currency: string | null;
  readonly description: string | null;
  readonly other: {
    readonly merchant: string | null;
    readonly note: string | null;
    readonly localDate: string;
    readonly source: string;
  } | null;
}

export type BankDuplicateAction = 'keep' | 'drop_bank' | 'drop_other';

export interface BankClient {
  list(householdId: string): Promise<BankConnectionView[]>;
  duplicates(householdId: string): Promise<BankDuplicateView[]>;
  connect(householdId: string, token: string): Promise<{ connectionId: string }>;
  configure(
    connectionId: string,
    mappings: readonly BankMapping[],
    months: number,
  ): Promise<{ enabled: number; jobs: number; webhook: 'active' | 'error' }>;
  disconnect(connectionId: string): Promise<void>;
  resolveDuplicate(itemId: string, action: BankDuplicateAction): Promise<void>;
}

/** Помилка з підказкою сервера (bank_token_invalid, bank_rate_limited, …). */
export class BankError extends Error {
  constructor(
    readonly hint: string,
    readonly status: number | null,
  ) {
    super(`bank error: ${hint}`);
    this.name = 'BankError';
  }
}

interface ConnRow {
  id: string;
  user_id: string;
  client_name: string | null;
  status: BankConnectionView['status'];
  webhook_status: BankConnectionView['webhookStatus'];
  last_event_at: string | null;
  connected_at: string | null;
  created_at: string;
  bank_accounts: {
    id: string;
    external_id: string;
    kind: 'card' | 'jar';
    title: string;
    currency: string | null;
    currency_numeric: number;
    masked_pan: string | null;
    balance_minor: number | null;
    account_id: string | null;
    import_enabled: boolean;
    is_shared: boolean;
    created_at: string;
  }[];
  bank_import_jobs: {
    id: string;
    bank_account_id: string;
    from_at: string;
    to_at: string;
    cursor_at: string;
    status: BankJobView['status'];
    imported: number;
    error: string | null;
    created_at: string;
  }[];
}

interface DupRow {
  id: string;
  occurred_at: string;
  amount_minor: number;
  currency: string | null;
  description: string | null;
  other: {
    merchant: string | null;
    note: string | null;
    local_date: string;
    source: string;
  } | null;
}

async function invokeError(error: unknown): Promise<BankError> {
  const ctx: unknown = (error as { context?: unknown } | null)?.context;
  if (ctx instanceof Response) {
    let hint = `http_${String(ctx.status)}`;
    try {
      const body = (await ctx.clone().json()) as { hint?: string; error?: string };
      hint = body.hint ?? body.error ?? hint;
    } catch {
      // тіло не JSON
    }
    return new BankError(hint, ctx.status);
  }
  return new BankError('bank_unavailable', null);
}

export function createSupabaseBankClient(client: CrabSupabaseClient): BankClient {
  async function invoke<T>(path: string, body: unknown): Promise<T> {
    const res = await client.functions.invoke<T>(`monobank/${path}`, { body: body as object });
    if (res.error || res.data === null) throw await invokeError(res.error);
    return res.data;
  }
  async function rpc(fn: string, args: Record<string, unknown>): Promise<void> {
    const { error } = await (
      client.rpc as unknown as (
        f: string,
        a: Record<string, unknown>,
      ) => PromiseLike<{ error: { message: string; hint?: string } | null }>
    )(fn, args);
    if (error) throw new BankError(error.hint ?? error.message, null);
  }
  return {
    async list(householdId) {
      const { data, error } = await client
        .from('bank_connections')
        .select(
          'id, user_id, client_name, status, webhook_status, last_event_at, connected_at, created_at, bank_accounts(id, external_id, kind, title, currency, currency_numeric, masked_pan, balance_minor, account_id, import_enabled, is_shared, created_at), bank_import_jobs(id, bank_account_id, from_at, to_at, cursor_at, status, imported, error, created_at)',
        )
        .eq('household_id', householdId)
        .neq('status', 'disconnected')
        .order('created_at');
      if (error) throw new BankError(error.message, null);
      return (data as unknown as ConnRow[]).map((c) => ({
        id: c.id,
        userId: c.user_id,
        clientName: c.client_name,
        status: c.status,
        webhookStatus: c.webhook_status,
        lastEventAt: c.last_event_at,
        connectedAt: c.connected_at,
        accounts: [...c.bank_accounts]
          .sort((a, b) =>
            a.kind === b.kind
              ? a.created_at.localeCompare(b.created_at)
              : a.kind === 'card'
                ? -1
                : 1,
          )
          .map((a) => ({
            id: a.id,
            externalId: a.external_id,
            kind: a.kind,
            title: a.title,
            currency: a.currency,
            currencyNumeric: a.currency_numeric,
            maskedPan: a.masked_pan,
            balanceMinor: a.balance_minor,
            accountId: a.account_id,
            importEnabled: a.import_enabled,
            isShared: a.is_shared,
          })),
        jobs: [...c.bank_import_jobs]
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .map((j) => ({
            id: j.id,
            bankAccountId: j.bank_account_id,
            fromAt: j.from_at,
            toAt: j.to_at,
            cursorAt: j.cursor_at,
            status: j.status,
            imported: j.imported,
            error: j.error,
          })),
      }));
    },
    async duplicates(householdId) {
      const { data, error } = await client
        .from('bank_items')
        .select(
          'id, occurred_at, amount_minor, currency, description, other:transactions!bank_items_duplicate_of_fkey(merchant, note, local_date, source)',
        )
        .eq('household_id', householdId)
        .eq('review_status', 'pending')
        .order('occurred_at', { ascending: false })
        .limit(50);
      if (error) throw new BankError(error.message, null);
      return (data as unknown as DupRow[]).map((d) => ({
        itemId: d.id,
        occurredAt: d.occurred_at,
        amountMinor: d.amount_minor,
        currency: d.currency,
        description: d.description,
        other: d.other
          ? {
              merchant: d.other.merchant,
              note: d.other.note,
              localDate: d.other.local_date,
              source: d.other.source,
            }
          : null,
      }));
    },
    connect: (householdId, token) => invoke('connect', { householdId, token }),
    configure: (connectionId, mappings, months) =>
      invoke('configure', { connectionId, mappings, months }),
    async disconnect(connectionId) {
      await invoke('disconnect', { connectionId });
    },
    resolveDuplicate: (itemId, action) =>
      rpc('resolve_bank_duplicate', { p_item_id: itemId, p_action: action }),
  };
}

const BankContext = createContext<BankClient | null>(null);

export function BankProvider({ client, children }: { client: BankClient; children: ReactNode }) {
  return <BankContext.Provider value={client}>{children}</BankContext.Provider>;
}

export function useBankClient(): BankClient | null {
  return useContext(BankContext);
}
