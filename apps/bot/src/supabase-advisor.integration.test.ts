/**
 * Фаза 9 проти локального Supabase: веб-порадник через HTTP-обробник Edge Function (той самий код,
 * що в Deno) з JWT користувача і скриптовою моделлю. Перевіряємо RLS (учасник бачить спільні +
 * свої дані, історія порадника — лише своя), дію з підтвердженням, журнал llm_calls і ліміт.
 * Пропускається без SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY.
 */
import { randomUUID } from 'node:crypto';
import {
  type AdvisorTurn,
  ADVISOR_PROMPT_VERSION,
  createFakeAiProvider,
  scriptedAdvisorReply,
} from '@crab/ai';
import { type FinanceServices, createFinanceServices } from '@crab/core';
import { type CrabSupabaseClient, createSupabaseFinanceRepository } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from './observability.js';
import { createAdvisorApi } from './advisor-api.js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = Boolean(url && anonKey && serviceKey);

interface User {
  client: CrabSupabaseClient;
  svc: FinanceServices;
  jwt: string;
}

async function signedIn(): Promise<User> {
  if (!url || !anonKey || !serviceKey) throw new Error('env');
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const email = `it9-${randomUUID()}@example.test`;
  const password = `pw-${randomUUID()}`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error) throw created.error;
  const client: CrabSupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: false },
  });
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error) throw signed.error;
  return {
    client,
    svc: createFinanceServices(createSupabaseFinanceRepository(client)),
    jwt: signed.data.session.access_token,
  };
}

describe.skipIf(!enabled)('Фаза 9: веб-порадник (інтеграція)', () => {
  let owner: User;
  let member: User;
  let stranger: User;
  let hid: string;
  const provider = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
  let api: (req: Request) => Promise<Response>;

  const ask = (u: User | null, body: unknown) =>
    api(
      new Request('http://edge/functions/v1/advisor', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(u ? { authorization: `Bearer ${u.jwt}` } : {}),
        },
        body: JSON.stringify(body),
      }),
    );

  beforeAll(async () => {
    if (!url || !anonKey) throw new Error('env');
    api = createAdvisorApi({
      url,
      anonKey,
      provider,
      log: createLogger({ sink: () => undefined }),
    });
    owner = await signedIn();
    member = await signedIn();
    stranger = await signedIn();
    hid = await owner.svc.households.create({ name: 'Фаза 9', displayName: 'Власник' });
    const { token } = await owner.svc.households.invite(hid);
    await member.svc.households.acceptInvite(token, 'Оля');
    const card = await owner.svc.accounts.create({
      householdId: hid,
      name: 'Картка',
      type: 'card',
      currency: 'UAH',
    });
    const cafe = await owner.svc.categories.create({ householdId: hid, name: 'Боулінг Т' });
    const tx = (u: User, amount: string, isShared: boolean) =>
      u.svc.transactions.create({
        householdId: hid,
        accountId: card.id,
        type: 'expense',
        amount,
        localDate: '2026-11-10',
        categoryId: cafe.id,
        merchant: 'Кавʼярня',
        isShared,
      });
    await tx(owner, '1000', true);
    await tx(owner, '7777', false); // особиста owner'а — member не бачить
    await tx(member, '250', false);
  });

  it('учасник: числа лише зі спільних + своїх; період і фільтри в тексті; історія своя', async () => {
    const res = await ask(member, {
      householdId: hid,
      question: 'Скільки витратили на боулінг в листопаді 2026?',
    });
    expect(res.status).toBe(200);
    const turn = (await res.json()) as AdvisorTurn;
    expect(turn.status).toBe('answered');
    const text = turn.answer.content.replace(/[\u00a0\u202f]/g, ' ');
    expect(text).toContain(
      '📅 Період: листопад 2026 (01.11.2026–30.11.2026); фільтри: категорія «Боулінг Т»',
    );
    expect(text).toContain('Витрати: 1 250 грн');
    expect(text).not.toContain('7 777');
    expect(text).not.toContain('8 777');

    expect((await member.svc.advisor.history(hid)).map((m) => m.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(await owner.svc.advisor.history(hid)).toHaveLength(0);

    const { data } = await member.client.from('llm_calls').select('purpose, prompt_version');
    expect(data?.filter((c) => c.purpose === 'advisor').length).toBe(3);
    expect(
      data?.every((c) => c.purpose !== 'advisor' || c.prompt_version === ADVISOR_PROMPT_VERSION),
    ).toBe(true);
  });

  it('пропозиція бюджету → нічого не змінено → підтвердження учасником (раз)', async () => {
    const res = await ask(member, { householdId: hid, question: 'Постав бюджет на боулінг 3000' });
    const turn = (await res.json()) as AdvisorTurn;
    const action = turn.actions[0];
    if (!action) throw new Error('no action');
    expect(action.status).toBe('pending');
    expect((await owner.svc.budgets.list(hid)).length).toBe(0);
    await expect(owner.svc.advisor.confirm(hid, action.id)).rejects.toThrow(); // чужа дія
    const done = await member.svc.advisor.confirm(hid, action.id);
    expect(done.status).toBe('confirmed');
    await expect(member.svc.advisor.confirm(hid, action.id)).rejects.toThrow();
    const line = (
      await owner.svc.budgets.overview({
        householdId: hid,
        monthKey: action.payload.kind === 'budget' ? action.payload.monthKey : '',
      })
    ).categories.find((l) => l.category?.name === 'Боулінг Т');
    expect(line?.limit.amount).toBe(300_000n);
  });

  it('401 без або з битим JWT, 403 чужий household, ліміт → повідомлення без моделі', async () => {
    expect((await ask(null, { householdId: hid, question: 'x?' })).status).toBe(401);
    const bad = await api(
      new Request('http://edge/advisor', {
        method: 'POST',
        headers: { authorization: 'Bearer nope' },
        body: JSON.stringify({ householdId: hid, question: 'x?' }),
      }),
    );
    expect(bad.status).toBe(401);
    expect((await ask(stranger, { householdId: hid, question: 'x?' })).status).toBe(403);

    await owner.svc.households.setAiDailyLimit(hid, 0.01);
    const before = provider.chats.length;
    // 3 виклики фейкової моделі ≈ 0.002 $; додамо витрат через журнал, щоб вийти за ліміт
    await owner.client.from('llm_calls').insert({
      household_id: hid,
      purpose: 'advisor',
      provider: 'fake',
      model: 'fake',
      status: 'ok',
      cost_usd: 0.02,
      latency_ms: 1,
    });
    const turn = (await (
      await ask(member, { householdId: hid, question: 'Скільки?' })
    ).json()) as AdvisorTurn;
    expect(turn.status).toBe('capped');
    expect(provider.chats.length).toBe(before);
  });
});
