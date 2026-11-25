import { describe, expect, it } from 'vitest';
import { AiProviderError } from '../provider.js';
import { createFakeAiProvider } from '../fake.js';
import { evaluateAdvisor } from '../eval/advisor.js';
import { runAdvisor } from './advisor.js';
import { ADVISOR_PROMPT_VERSION } from './prompt.js';
import { createAdvisorDemo } from './demo.js';
import { digestComment } from './digest-comment.js';
import { checkGrounding, extractNumbers } from './grounding.js';
import { scriptedAdvisorReply } from './scripted.js';

const NOW = '2026-11-24T10:00:00Z';
const yes = () => Promise.resolve(true);

async function run(
  replies: Parameters<typeof createFakeAiProvider>[0],
  question = 'Скільки ми витратили цього місяця?',
  allowed: () => Promise<boolean> = yes,
) {
  const demo = await createAdvisorDemo();
  const provider = createFakeAiProvider(replies);
  const res = await runAdvisor({
    provider,
    services: demo.services,
    household: demo.household,
    question,
    history: [],
    channel: 'web',
    allowed,
    clock: () => NOW,
  });
  return { res, provider, demo };
}

const spendingCall = {
  content: null,
  toolCalls: [{ id: 'c1', name: 'get_spending', arguments: '{"month":"2026-11"}' }],
};

describe('grounding', () => {
  it('нормалізує числа з пробілами, комами й дати', () => {
    const e = extractNumbers('Витрати 17 249 грн (50,8%) за 01.11.2026–30.11.2026, 2026-10-05');
    expect([...e.numbers].sort()).toEqual(['17249', '50.8']);
    expect(e.dates.has('2026-11-01') && e.dates.has('2026-10-05')).toBe(true);
  });

  it('пропускає числа з джерел і малі лічильники, ловить вигадані', () => {
    const src = ['{"expense":"17\u00a0249 грн","share":"50,8%"}'];
    expect(checkGrounding('Витрати 17 249 грн — 50,8%, у 3 категоріях', src).ok).toBe(true);
    expect(checkGrounding('Витрати 17 250 грн', src).ungrounded).toEqual(['17 250']);
    expect(checkGrounding('Це 5% від доходу', src).ungrounded).toEqual(['5']);
    expect(checkGrounding('До 01.12.2026', src).ungrounded).toEqual(['01.12.2026']);
  });
});

describe('runAdvisor', () => {
  it('відповідь з інструментів + рядок з періодом і фільтрами', async () => {
    const { res, provider } = await run({
      chatReplies: [spendingCall, 'Витрати: 17 249 грн, доходи: 45 000 грн.'],
    });
    expect(res.status).toBe('answered');
    expect(res.answer).toMatch(
      /^📅 Період: листопад 2026 \(01\.11\.2026–30\.11\.2026\); фільтри: немає; валюта: UAH\n\nВитрати: 17 249 грн/,
    );
    expect(res.calls).toHaveLength(2);
    expect(
      res.calls.every((c) => c.purpose === 'advisor' && c.promptVersion === ADVISOR_PROMPT_VERSION),
    ).toBe(true);
    // модель отримує результати інструментів, а не SQL
    const toolMsg = provider.chats[1]?.messages.find((m) => m.role === 'tool');
    expect(toolMsg?.content).toContain('17\u00a0249');
  });

  it('вигадане число → одна спроба виправлення → детермінована відповідь з фактів', async () => {
    const { res, provider } = await run({
      chatReplies: [spendingCall, 'Витрати: 18 000 грн.', 'Все одно 18 000 грн.'],
    });
    expect(provider.chats).toHaveLength(3);
    expect(provider.chats[2]?.messages.at(-1)?.content).toContain('18 000');
    expect(res.status).toBe('fallback');
    expect(res.ungrounded).toEqual(['18 000']);
    expect(res.answer).toContain('Витрати: 17\u00a0249');
    expect(res.answer).not.toContain('18 000');
    expect(res.calls.filter((c) => c.status === 'invalid')).toHaveLength(2);
  });

  it('виправлення з першої спроби приймається', async () => {
    const { res } = await run({
      chatReplies: [spendingCall, 'Витрати: 18 000 грн.', 'Витрати: 17 249 грн.'],
    });
    expect(res.status).toBe('answered');
  });

  it('ліміт вичерпано — модель не викликаємо', async () => {
    const { res, provider } = await run({ chatReplies: ['x'] }, 'Скільки?', () =>
      Promise.resolve(false),
    );
    expect(res.status).toBe('capped');
    expect(res.answer).toContain('ліміт');
    expect(provider.chats).toHaveLength(0);
  });

  it('ліміт вичерпався посеред ходу — відповідь з уже отриманих фактів', async () => {
    let n = 0;
    const { res, provider } = await run({ chatReplies: [spendingCall, 'ok'] }, 'Скільки?', () =>
      Promise.resolve((n += 1) === 1),
    );
    expect(provider.chats).toHaveLength(1);
    expect(res.status).toBe('fallback');
    expect(res.answer).toContain('17\u00a0249');
  });

  it('помилка провайдера без фактів — «тимчасово недоступний»', async () => {
    const { res } = await run({ chatReplies: [new AiProviderError('unavailable', 'down')] });
    expect(res.status).toBe('unavailable');
    expect(res.calls[0]?.status).toBe('error');
  });

  it('невідома категорія — помилка інструмента йде моделі, не падає', async () => {
    const { res, provider } = await run({
      chatReplies: [
        {
          content: null,
          toolCalls: [{ id: 'c', name: 'get_spending', arguments: '{"category":"Яхти"}' }],
        },
        'Категорії «Яхти» немає.',
      ],
    });
    expect(res.status).toBe('answered');
    expect(provider.chats[1]?.messages.at(-1)?.content).toContain('не знайдено');
  });

  it('propose_budget створює дію, яку виконує лише підтвердження', async () => {
    const { res, demo } = await run(
      {
        chatReplies: [
          {
            content: null,
            toolCalls: [
              {
                id: 'p',
                name: 'propose_budget',
                arguments: '{"category":"Таксі","amount":"1500"}',
              },
            ],
          },
          'Пропоную ліміт 1 500 грн на таксі — підтвердіть.',
        ],
      },
      'Постав бюджет на таксі 1500',
    );
    expect(res.actions).toHaveLength(1);
    const action = res.actions[0];
    if (!action) throw new Error('no action');
    expect(action.status).toBe('pending');
    const hid = demo.householdId;
    const before = await demo.services.budgets.overview({ householdId: hid });
    expect(before.categories.some((l) => l.category?.name === 'Таксі')).toBe(false);
    await demo.services.advisor.confirm(hid, action.id);
    const after = await demo.services.budgets.overview({ householdId: hid });
    expect(after.categories.find((l) => l.category?.name === 'Таксі')?.limit.amount).toBe(150000n);
  });

  it('eval: 20 питань → 0 вигаданих чисел, період у кожній відповіді', async () => {
    const r = await evaluateAdvisor(createFakeAiProvider({ chatFallback: scriptedAdvisorReply }));
    expect(r.total).toBe(20);
    expect(r.fabricatedNumbers).toBe(0);
    expect([r.scopeOk, r.toolsOk, r.expectOk]).toEqual([20, 20, 20]);
  });
});

describe('digestComment', () => {
  const digest = 'Тиждень 16.11–22.11\nВитрати: 4 500 грн\n1. Їжа: 2 100 грн';

  it('коментар з числами дайджесту', async () => {
    const provider = createFakeAiProvider({ chatReplies: ['Витрати 4 500 грн, найбільше — їжа.'] });
    const r = await digestComment({ provider, digestText: digest, allowed: yes });
    expect(r.comment).toBe('Витрати 4 500 грн, найбільше — їжа.');
    expect(r.calls[0]?.purpose).toBe('digest_comment');
  });

  it('вигадане число, ліміт, помилка або без AI → null (лише цифри)', async () => {
    const bad = createFakeAiProvider({ chatReplies: ['Ви заощадили 9 999 грн.'] });
    expect(
      (await digestComment({ provider: bad, digestText: digest, allowed: yes })).comment,
    ).toBeNull();
    const p = createFakeAiProvider({ chatReplies: ['ok'] });
    const capped = await digestComment({
      provider: p,
      digestText: digest,
      allowed: () => Promise.resolve(false),
    });
    expect([capped.comment, p.chats.length]).toEqual([null, 0]);
    const down = createFakeAiProvider({ chatReplies: [new AiProviderError('timeout', 't')] });
    const r = await digestComment({ provider: down, digestText: digest, allowed: yes });
    expect([r.comment, r.calls[0]?.status]).toEqual([null, 'error']);
    expect(
      (await digestComment({ provider: null, digestText: digest, allowed: yes })).comment,
    ).toBeNull();
  });
});
