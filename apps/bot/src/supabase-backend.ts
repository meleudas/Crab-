import {
  type Json,
  type LocalDate,
  TtlCache,
  assertCurrencyCode,
  createFinanceServices,
  money,
  scrubText,
  withLookupCache,
} from '@crab/core';
import {
  type CrabSupabaseClient,
  createSupabaseFinanceRepository,
  mapPostgrestError,
} from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { createSupabaseAiParseCache } from './ai-parse-cache.js';
import type { AlertStore, BotBackend, LlmCallStore, OpsHealth } from './backend.js';
import type {
  Draft,
  DraftAwaiting,
  DraftKind,
  DraftPayload,
  DraftStatus,
  DraftStore,
} from './drafts.js';

export interface SupabaseBotConfig {
  readonly url: string;
  readonly anonKey: string;
  readonly serviceRoleKey: string;
  /** JWT secret проєкту Supabase: бот підписує короткі токени від імені привʼязаного користувача. */
  readonly jwtSecret: string;
  /** Час життя токена сесії, секунди. */
  readonly tokenTtlSec?: number;
}

function b64url(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * HS256 JWT `role=authenticated` для користувача: усі запити бота йдуть під RLS цього
 * користувача, як і з web. `crab_channel=telegram` потрапляє в audit_log.channel.
 * WebCrypto — однаково в Node і в Deno (Supabase Edge Functions).
 */
export async function mintUserJwt(
  userId: string,
  secret: string,
  ttlSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      sub: userId,
      role: 'authenticated',
      aud: 'authenticated',
      iat: nowSec,
      exp: nowSec + ttlSec,
      crab_channel: 'telegram',
    }),
  );
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

interface DraftRow {
  id: number;
  household_id: string;
  chat_id: number;
  message_id: number | null;
  kind: string;
  payload: Json;
  status: string;
  awaiting: string | null;
  result_id: string | null;
}

function toDraft(r: DraftRow): Draft {
  return {
    id: String(r.id),
    householdId: r.household_id,
    chatId: r.chat_id,
    messageId: r.message_id,
    kind: r.kind as DraftKind,
    payload: r.payload as unknown as DraftPayload,
    status: r.status as DraftStatus,
    awaiting: r.awaiting as DraftAwaiting | null,
    resultId: r.result_id,
  };
}

const DRAFT_COLUMNS =
  'id, household_id, chat_id, message_id, kind, payload, status, awaiting, result_id';

/** Чернетки в public.bot_drafts під RLS користувача (бачить лише свої). */
export function createSupabaseDraftStore(client: CrabSupabaseClient): DraftStore {
  async function one(
    query: PromiseLike<{
      data: DraftRow | null;
      error: Parameters<typeof mapPostgrestError>[0] | null;
    }>,
  ) {
    const { data, error } = await query;
    if (error) throw mapPostgrestError(error);
    return data ? toDraft(data) : null;
  }
  return {
    async create(input) {
      const d = await one(
        client
          .from('bot_drafts')
          .insert({
            household_id: input.householdId,
            chat_id: input.chatId,
            kind: input.kind,
            payload: input.payload as unknown as NonNullable<Json>,
          })
          .select(DRAFT_COLUMNS)
          .single(),
      );
      if (!d) throw new Error('draft insert returned nothing');
      return d;
    },
    get: (id) =>
      one(client.from('bot_drafts').select(DRAFT_COLUMNS).eq('id', Number(id)).maybeSingle()),
    async update(id, patch) {
      const row: {
        message_id?: number;
        payload?: NonNullable<Json>;
        status?: string;
        awaiting?: string | null;
        result_id?: string | null;
      } = {};
      if (patch.messageId !== undefined) row.message_id = patch.messageId;
      if (patch.payload !== undefined) row.payload = patch.payload as unknown as NonNullable<Json>;
      if (patch.status !== undefined) row.status = patch.status;
      if (patch.awaiting !== undefined) row.awaiting = patch.awaiting;
      if (patch.resultId !== undefined) row.result_id = patch.resultId;
      const d = await one(
        client.from('bot_drafts').update(row).eq('id', Number(id)).select(DRAFT_COLUMNS).single(),
      );
      if (!d) throw new Error(`draft ${id} not found`);
      return d;
    },
    findAwaiting: (chatId) =>
      one(
        client
          .from('bot_drafts')
          .select(DRAFT_COLUMNS)
          .eq('chat_id', chatId)
          .eq('status', 'pending')
          .not('awaiting', 'is', null)
          .gt('expires_at', new Date().toISOString())
          .order('id', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ),
    async cancelPending(chatId) {
      const { data, error } = await client
        .from('bot_drafts')
        .update({ status: 'cancelled', awaiting: null })
        .eq('chat_id', chatId)
        .eq('status', 'pending')
        .select(DRAFT_COLUMNS);
      if (error) throw mapPostgrestError(error);
      return data.map(toDraft);
    },
  };
}

/** Журнал AI у public.llm_calls (RLS: лише свої рядки). */
export function createSupabaseLlmCallStore(client: CrabSupabaseClient): LlmCallStore {
  return {
    async record(householdId, calls) {
      if (calls.length === 0) return [];
      const { data, error } = await client
        .from('llm_calls')
        .insert(
          calls.map((c) => ({
            household_id: householdId,
            purpose: c.purpose,
            provider: c.provider,
            model: c.model,
            prompt_version: c.promptVersion,
            status: c.status,
            // фаза 10 (рішення 69): у журналі AI — без сум і назв
            error: c.error === null ? null : scrubText(c.error).slice(0, 500),
            input_tokens: c.inputTokens,
            output_tokens: c.outputTokens,
            audio_seconds: c.audioSeconds,
            cost_usd: c.costUsd,
            latency_ms: c.latencyMs,
          })),
        )
        .select('id');
      if (error) throw mapPostgrestError(error);
      return data.map((r) => String(r.id));
    },
    async resolve(ids, outcome) {
      if (ids.length === 0) return;
      const { error } = await client
        .from('llm_calls')
        .update({ accepted: outcome.accepted, corrected: outcome.corrected })
        .in('id', ids.map(Number));
      if (error) throw mapPostgrestError(error);
    },
  };
}

export function createSupabaseAlertStore(client: CrabSupabaseClient): AlertStore {
  return {
    async claim(a) {
      const { data, error } = await client.rpc('claim_budget_alert', {
        p_budget_id: a.budgetId,
        p_month: a.month,
        p_level: a.level,
        p_local_date: a.localDate,
      });
      if (error) throw mapPostgrestError(error);
      return data;
    },
    async claimPrice(transactionId) {
      const { data, error } = await client.rpc('claim_price_alert', {
        p_transaction_id: transactionId,
      });
      if (error) throw mapPostgrestError(error);
      return data;
    },
  };
}

/** Прод-бекенд: service_role лише для службових RPC, усе інше — від імені користувача. */
export function createSupabaseBotBackend(config: SupabaseBotConfig): BotBackend {
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const service: CrabSupabaseClient = createClient(config.url, config.serviceRoleKey, opts);
  // Спільний кеш isolate: категорії, правила, налаштування, рахунки. Ключі містять userId
  // там, де дані особисті (правила, settings, список household).
  const lookups = new TtlCache({ max: 1000 });
  const check = (error: Parameters<typeof mapPostgrestError>[0] | null) => {
    if (error) throw mapPostgrestError(error);
  };
  return {
    async claimUpdate(updateId) {
      const { data, error } = await service.rpc('bot_claim_update', { p_update_id: updateId });
      check(error);
      return data === true;
    },
    async releaseUpdate(updateId) {
      check((await service.rpc('bot_release_update', { p_update_id: updateId })).error);
    },
    async consumeLinkToken(token, telegramUserId, username) {
      const { error } = await service.rpc('consume_telegram_link_token', {
        p_token: token,
        p_telegram_user_id: telegramUserId,
        ...(username ? { p_telegram_username: username } : {}),
      });
      check(error);
    },
    async resolveUser(telegramUserId) {
      const { data, error } = await service.rpc('bot_resolve_telegram_user', {
        p_telegram_user_id: telegramUserId,
      });
      check(error);
      return data ?? null;
    },
    async session(userId) {
      const jwt = await mintUserJwt(userId, config.jwtSecret, config.tokenTtlSec ?? 300);
      const client: CrabSupabaseClient = createClient(config.url, config.anonKey, {
        ...opts,
        global: { headers: { Authorization: `Bearer ${jwt}` } },
      });
      const repo = withLookupCache(createSupabaseFinanceRepository(client), {
        cache: lookups,
        userId,
      });
      return {
        userId,
        services: createFinanceServices(repo),
        drafts: createSupabaseDraftStore(client),
        llmCalls: createSupabaseLlmCallStore(client),
        parseCache: createSupabaseAiParseCache(client),
        alerts: createSupabaseAlertStore(client),
      };
    },
    async claimBudgetJobs(limit) {
      const { data, error } = await service.rpc('bot_claim_jobs', {
        p_kind: 'budget_check',
        p_limit: limit,
      });
      check(error);
      return (data ?? []).map((j) => ({
        id: String(j.id),
        householdId: j.household_id,
        localDate: ((j.payload as { local_date?: string } | null)?.local_date ?? '') as LocalDate,
        attempts: j.attempts,
        timeZone: j.time_zone,
      }));
    },
    async deferJob(jobId, until) {
      check(
        (await service.rpc('bot_defer_job', { p_job_id: Number(jobId), p_until: until })).error,
      );
    },
    async finishJob(jobId, error) {
      check(
        (
          await service.rpc('bot_finish_job', {
            p_job_id: Number(jobId),
            ...(error !== null ? { p_error: error } : {}),
          })
        ).error,
      );
    },
    async budgetRecipients(householdId) {
      const { data, error } = await service.rpc('bot_budget_recipients', {
        p_household_id: householdId,
      });
      check(error);
      return (data ?? []).map((r) => ({ userId: r.user_id, chatId: r.telegram_user_id }));
    },
    async claimJobs(kind, limit) {
      const { data, error } = await service.rpc('bot_claim_jobs', { p_kind: kind, p_limit: limit });
      check(error);
      return (data ?? []).map((j) => ({
        id: String(j.id),
        kind,
        householdId: j.household_id,
        payload:
          j.payload !== null && typeof j.payload === 'object' && !Array.isArray(j.payload)
            ? j.payload
            : {},
        attempts: j.attempts,
        timeZone: j.time_zone,
      }));
    },
    async runSchedules() {
      check((await service.rpc('bot_run_schedules', {})).error);
    },
    async recurringReminder(occurrenceId) {
      const { data, error } = await service.rpc('bot_recurring_reminder', {
        p_occurrence_id: occurrenceId,
      });
      check(error);
      const r = data?.[0];
      if (!r) return null;
      return {
        occurrenceId: r.occurrence_id,
        paymentId: r.payment_id,
        householdId: r.household_id,
        userId: r.user_id,
        chatId: r.telegram_user_id,
        name: r.name,
        type: r.type,
        amount: money(BigInt(r.amount_minor), assertCurrencyCode(r.currency)),
        dueDate: r.due_date as LocalDate,
      };
    },
    async digestRecipients(householdId) {
      const { data, error } = await service.rpc('bot_digest_recipients', {
        p_household_id: householdId,
      });
      check(error);
      return (data ?? []).map((r) => ({ userId: r.user_id, chatId: r.telegram_user_id }));
    },
    async ownerRecipients(householdId) {
      const { data, error } = await service.rpc('bot_owner_recipients', {
        p_household_id: householdId,
      });
      check(error);
      return (data ?? []).map((r) => ({ userId: r.user_id, chatId: r.telegram_user_id }));
    },
    async health() {
      const { data, error } = await service.rpc('ops_health');
      check(error);
      return data as unknown as OpsHealth;
    },
  };
}
