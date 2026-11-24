import { createHmac } from 'node:crypto';
import { type Json, createFinanceServices } from '@crab/core';
import {
  type CrabSupabaseClient,
  createSupabaseFinanceRepository,
  mapPostgrestError,
} from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import type { BotBackend } from './backend.js';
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

const b64url = (data: string | Buffer) => Buffer.from(data).toString('base64url');

/**
 * HS256 JWT `role=authenticated` для користувача: усі запити бота йдуть під RLS цього
 * користувача, як і з web. `crab_channel=telegram` потрапляє в audit_log.channel.
 */
export function mintUserJwt(
  userId: string,
  secret: string,
  ttlSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): string {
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
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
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
            payload: { ...input.payload },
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
      if (patch.payload !== undefined) row.payload = { ...patch.payload };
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

/** Прод-бекенд: service_role лише для службових RPC, усе інше — від імені користувача. */
export function createSupabaseBotBackend(config: SupabaseBotConfig): BotBackend {
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const service: CrabSupabaseClient = createClient(config.url, config.serviceRoleKey, opts);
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
    session(userId) {
      const jwt = mintUserJwt(userId, config.jwtSecret, config.tokenTtlSec ?? 300);
      const client: CrabSupabaseClient = createClient(config.url, config.anonKey, {
        ...opts,
        global: { headers: { Authorization: `Bearer ${jwt}` } },
      });
      return Promise.resolve({
        userId,
        services: createFinanceServices(createSupabaseFinanceRepository(client)),
        drafts: createSupabaseDraftStore(client),
      });
    },
  };
}
