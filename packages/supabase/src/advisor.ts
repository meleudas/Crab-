import {
  type AdvisorAction,
  type AdvisorActionPayload,
  type AdvisorActionStatus,
  type AdvisorMessage,
  type FinanceRepository,
  type Json,
  type LocalDate,
  type Tables,
  ValidationError,
  assertCurrencyCode,
} from '@crab/core';
import type { PostgrestError } from '@supabase/supabase-js';
import type { CrabSupabaseClient } from './repository.js';

type AdvisorMethods = Pick<
  FinanceRepository,
  | 'listAdvisorMessages'
  | 'addAdvisorMessage'
  | 'clearAdvisorMessages'
  | 'createAdvisorAction'
  | 'getAdvisorAction'
  | 'listAdvisorActions'
  | 'transitionAdvisorAction'
>;

const MESSAGE_COLUMNS = 'id, household_id, role, content, scope, channel, created_at';
const ACTION_COLUMNS = 'id, household_id, kind, payload, summary, status, result_id, created_at';

type MessageRow = Pick<
  Tables<'advisor_messages'>,
  'id' | 'household_id' | 'role' | 'content' | 'scope' | 'channel' | 'created_at'
>;
type ActionRow = Pick<
  Tables<'advisor_actions'>,
  'id' | 'household_id' | 'kind' | 'payload' | 'summary' | 'status' | 'result_id' | 'created_at'
>;

function toMessage(r: MessageRow): AdvisorMessage {
  return {
    id: r.id,
    householdId: r.household_id,
    role: r.role === 'assistant' ? 'assistant' : 'user',
    content: r.content,
    scope: r.scope,
    channel: r.channel === 'telegram' ? 'telegram' : 'web',
    createdAt: r.created_at,
  };
}

const str = (o: Record<string, unknown>, k: string): string | null =>
  typeof o[k] === 'string' ? o[k] : null;

/** payload з БД (jsonb) → типізована дія; невідомий формат — помилка, а не мовчазне виконання. */
function toPayload(json: Json): AdvisorActionPayload {
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new ValidationError('payload', 'invalid');
  const o = json as Record<string, unknown>;
  const currency = assertCurrencyCode(str(o, 'currency') ?? '');
  if (o.kind === 'budget') {
    const amountMinor = str(o, 'amountMinor');
    const monthKey = str(o, 'monthKey');
    if (!amountMinor || !/^\d+$/.test(amountMinor) || !monthKey)
      throw new ValidationError('payload', 'invalid');
    return {
      kind: 'budget',
      categoryId: str(o, 'categoryId'),
      categoryName: str(o, 'categoryName'),
      amountMinor,
      currency,
      monthKey,
    };
  }
  if (o.kind === 'goal') {
    const name = str(o, 'name');
    const targetMinor = str(o, 'targetMinor');
    if (!name || !targetMinor || !/^\d+$/.test(targetMinor))
      throw new ValidationError('payload', 'invalid');
    return {
      kind: 'goal',
      name,
      targetMinor,
      currency,
      deadline: str(o, 'deadline') as LocalDate | null,
      priority: typeof o.priority === 'number' ? o.priority : 3,
      isShared: o.isShared !== false,
    };
  }
  throw new ValidationError('payload', 'invalid');
}

function toAction(r: ActionRow): AdvisorAction {
  const status: AdvisorActionStatus =
    r.status === 'confirmed' || r.status === 'cancelled' ? r.status : 'pending';
  const payload = toPayload(r.payload);
  return {
    id: r.id,
    householdId: r.household_id,
    kind: payload.kind,
    payload,
    summary: r.summary,
    status,
    resultId: r.result_id,
    createdAt: r.created_at,
  };
}

/** Фаза 9: історія порадника й дії. RLS: кожен користувач бачить і змінює лише своє. */
export function createSupabaseAdvisor(
  client: CrabSupabaseClient,
  h: {
    unwrap: <T>(result: { data: T; error: PostgrestError | null }) => NonNullable<T>;
    check: (result: { error: PostgrestError | null }) => void;
  },
): AdvisorMethods {
  return {
    async listAdvisorMessages(householdId, limit) {
      const rows = h.unwrap(
        await client
          .from('advisor_messages')
          .select(MESSAGE_COLUMNS)
          .eq('household_id', householdId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(limit),
      );
      return rows.map(toMessage).reverse();
    },
    async addAdvisorMessage(input) {
      const row = h.unwrap(
        await client
          .from('advisor_messages')
          .insert({
            household_id: input.householdId,
            role: input.role,
            content: input.content.slice(0, 8000),
            scope: input.scope?.slice(0, 2000) ?? null,
            channel: input.channel,
          })
          .select(MESSAGE_COLUMNS)
          .single(),
      );
      return toMessage(row);
    },
    async clearAdvisorMessages(householdId) {
      h.check(await client.from('advisor_messages').delete().eq('household_id', householdId));
    },
    async createAdvisorAction(input) {
      const row = h.unwrap(
        await client
          .from('advisor_actions')
          .insert({
            household_id: input.householdId,
            kind: input.payload.kind,
            payload: input.payload as unknown as NonNullable<Json>,
            summary: input.summary,
          })
          .select(ACTION_COLUMNS)
          .single(),
      );
      return toAction(row);
    },
    async getAdvisorAction(householdId, actionId) {
      const { data, error } = await client
        .from('advisor_actions')
        .select(ACTION_COLUMNS)
        .eq('household_id', householdId)
        .eq('id', actionId)
        .maybeSingle();
      h.check({ error });
      return data ? toAction(data) : null;
    },
    async listAdvisorActions(householdId, status) {
      let q = client
        .from('advisor_actions')
        .select(ACTION_COLUMNS)
        .eq('household_id', householdId)
        .order('created_at', { ascending: true });
      if (status) q = q.eq('status', status);
      return h.unwrap(await q).map(toAction);
    },
    async transitionAdvisorAction(householdId, actionId, from, to, resultId) {
      // Умова status = from у самому UPDATE — атомарно (друге підтвердження оновить 0 рядків).
      const { data, error } = await client
        .from('advisor_actions')
        .update({ status: to, result_id: resultId })
        .eq('household_id', householdId)
        .eq('id', actionId)
        .eq('status', from)
        .select(ACTION_COLUMNS);
      h.check({ error });
      const row = data?.[0];
      return row ? toAction(row) : null;
    },
  };
}
