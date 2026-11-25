import { createFinanceServices, createMemoryRepository } from '@crab/core';
import { describe, expect, it } from 'vitest';
import type { AiCallRecord } from '../provider.js';
import { createFakeAiProvider } from '../fake.js';
import { extractUntrusted } from '../security.js';
import { ADVISOR_DISABLED_TEXT, askAdvisor } from './session.js';
import { scriptedAdvisorReply } from './scripted.js';

const NOW = '2026-11-24T10:00:00Z';

async function setup() {
  const clock = () => NOW;
  const repo = createMemoryRepository({ clock });
  const services = createFinanceServices(repo, clock);
  const hid = await services.households.create({ name: 'Дім', displayName: 'Макс' });
  const card = await services.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
  });
  const cafe = await services.categories.create({ householdId: hid, name: 'Кафе' });
  await services.transactions.create({
    householdId: hid,
    accountId: card.id,
    type: 'expense',
    amount: '640',
    localDate: '2026-11-20',
    categoryId: cafe.id,
  });
  const household = (await services.households.list())[0];
  if (!household) throw new Error('no household');
  return { repo, services, household };
}

describe('askAdvisor', () => {
  it('зберігає питання й відповідь з періодом, пише llm_calls, передає історію', async () => {
    const { services, household } = await setup();
    const provider = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
    const logged: AiCallRecord[] = [];
    const deps = {
      provider,
      services,
      household,
      channel: 'telegram' as const,
      recordCalls: (c: readonly AiCallRecord[]) => {
        logged.push(...c);
        return Promise.resolve();
      },
      clock: () => NOW,
    };
    const turn = await askAdvisor(deps, '  Скільки витратили на кафе?  ');
    expect(turn.status).toBe('answered');
    expect(turn.question.content).toBe('Скільки витратили на кафе?');
    expect(turn.answer.content).toContain('640');
    expect(turn.answer.scope).toContain('Період: листопад 2026');
    expect(logged.length).toBe(3);
    await askAdvisor(deps, 'А в жовтні?');
    // друге питання бачить попередню розмову
    const userText = (content: string | null | undefined) => {
      const raw = content ?? '';
      return extractUntrusted('question', raw) ?? extractUntrusted('history', raw) ?? raw;
    };
    const second = provider.chats.find((c) =>
      c.messages.some((m) => m.role === 'user' && userText(m.content) === 'А в жовтні?'),
    );
    expect(
      second?.messages.filter((m) => m.role === 'user').map((m) => userText(m.content)),
    ).toEqual(['Скільки витратили на кафе?', 'А в жовтні?']);
    expect((await services.advisor.history(household.id)).map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
  });

  it('спільний денний ліміт: враховує витрати поточного ходу; без AI — повідомлення', async () => {
    const { repo, services, household } = await setup();
    await services.households.setAiDailyLimit(household.id, 0.01);
    repo.recordAiCost(household.id, 0.0095);
    const provider = createFakeAiProvider({ chatFallback: scriptedAdvisorReply });
    const turn = await askAdvisor(
      { provider, services, household, channel: 'web', recordCalls: () => Promise.resolve() },
      'Скільки витратили?',
    );
    expect(provider.chats).toHaveLength(1); // далі — ліміт
    expect(turn.status).toBe('capped');

    repo.recordAiCost(household.id, 0.01);
    const capped = await askAdvisor(
      { provider, services, household, channel: 'web', recordCalls: () => Promise.resolve() },
      'Ще?',
    );
    expect(capped.status).toBe('capped');
    expect(capped.answer.content).toContain('ліміт');

    const none = await askAdvisor(
      { provider: null, services, household, channel: 'web', recordCalls: () => Promise.resolve() },
      'Привіт?',
    );
    expect([none.status, none.answer.content]).toEqual(['disabled', ADVISOR_DISABLED_TEXT]);
  });
});
