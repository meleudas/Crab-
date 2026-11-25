import type { CategoryRule } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { parseEntryWithAi, amountsInText, validateAiOutput } from './entry-parser.js';
import { buildEntryPrompt, ENTRY_PROMPT_VERSION } from './entry-prompt.js';
import { evalFixture } from './eval/fixture.js';
import { EVAL_HOLDOUT, EVAL_PHRASES, type EvalPhrase } from './eval/phrases.js';
import { evaluateParser } from './eval/run.js';
import { createFakeAiProvider } from './fake.js';
import { audioFormat, createOpenRouterProvider, extractJsonText } from './openrouter.js';
import { estimateAiCostUsd } from './pricing.js';
import { AiProviderError, type JsonCompletionRequest } from './provider.js';
import { extractUntrusted, UNTRUSTED_OPEN } from './security.js';
import { transcribeVoice } from './voice.js';

const fx = evalFixture();
const ctx = { ...fx, baseCurrency: 'UAH' as const };

/** Відповідь моделі у форматі схеми; alias-и беремо з промпту за назвами. */
function answer(
  req: JsonCompletionRequest,
  o: Partial<{
    kind: string;
    amount: string | null;
    currency: string | null;
    date: string | null;
    category: string | null;
    account: string | null;
    from: string | null;
    to: string | null;
    merchant: string | null;
    note: string | null;
    confidence: number;
  }>,
): string {
  const alias = (prefix: 'a' | 'c', name: string | null | undefined) => {
    if (!name) return null;
    const line = req.user
      .split('\n')
      .find(
        (l) =>
          l.startsWith(prefix) &&
          (l.split(' | ')[1] === name || l.split(' | ')[1]?.endsWith(`/ ${name}`)),
      );
    return line?.split(' | ')[0] ?? `${prefix}999`;
  };
  return JSON.stringify({
    kind: o.kind ?? 'expense',
    amount: o.amount ?? null,
    currency: o.currency ?? null,
    date: o.date ?? null,
    category_id: alias('c', o.category),
    account_id: alias('a', o.account),
    from_account_id: alias('a', o.from),
    to_account_id: alias('a', o.to),
    merchant: o.merchant ?? null,
    note: o.note ?? null,
    confidence: o.confidence ?? 0.9,
  });
}

const accName = (id: string | undefined) => fx.accounts.find((a) => a.id === id)?.name ?? null;

/** «Ідеальна модель»: відповідає очікуванням eval-набору (перевіряє, що guardrails не псують правильне). */
function oracle(set: readonly EvalPhrase[]) {
  return (req: JsonCompletionRequest) => {
    const text = extractUntrusted('message', req.user) ?? '';
    const p = set.find((x) => x.text === text);
    if (!p) return answer(req, { kind: 'unknown' });
    return answer(req, {
      kind: p.kind,
      amount: p.amount === 'ambiguous' ? '1250' : p.amount,
      currency: p.currency ?? null,
      date: p.date ?? null,
      category: p.category ?? null,
      account: accName(p.account),
      from: accName(p.from),
      to: accName(p.to),
    });
  };
}

describe('validateAiOutput', () => {
  const { aliases } = buildEntryPrompt({ text: 'x', ...ctx });
  const today = fx.today;
  it('maps aliases to real ids and drops unknown ones', () => {
    const r = validateAiOutput(
      JSON.stringify({
        kind: 'expense',
        amount: '65',
        currency: null,
        date: null,
        category_id: 'c2',
        account_id: 'a404',
        from_account_id: null,
        to_account_id: null,
        merchant: ' Aroma Kava ',
        note: null,
        confidence: 0.8,
      }),
      aliases,
      today,
    );
    expect(r.ok && r.value.categoryId).toBe('cat:Продукти');
    expect(r.ok && r.value.accountId).toBeNull();
    expect(r.ok && r.value.merchant).toBe('Aroma Kava');
  });
  it.each([
    ['not json', 'not_json'],
    ['[]', 'not_object'],
    ['{"kind":"bet","amount":"1","currency":null,"confidence":1}', 'kind'],
    ['{"kind":"expense","amount":"1,5","currency":null,"confidence":1}', 'amount'],
    ['{"kind":"expense","amount":"0","currency":null,"confidence":1}', 'amount'],
    ['{"kind":"expense","amount":"5","currency":"BTC","confidence":1}', 'currency'],
    ['{"kind":"expense","amount":"5","currency":null,"confidence":7}', 'confidence'],
    ['{"kind":"expense","amount":"5","currency":null,"confidence":1,"date":"вчора"}', 'date'],
  ])('rejects %s', (raw, reason) => {
    expect(validateAiOutput(raw, aliases, today)).toEqual({ ok: false, reason });
  });
  it('ignores dates outside a sane window', () => {
    const r = validateAiOutput(
      '{"kind":"expense","amount":"5","currency":null,"confidence":1,"date":"2019-01-01"}',
      aliases,
      today,
    );
    expect(r.ok && r.value.date).toBeNull();
  });
});

describe('amountsInText', () => {
  it('finds every literal amount incl. thousands shorthand and ambiguous options', () => {
    expect([...amountsInText('кава 65 і круасан 40,50')]).toEqual(['65', '40.5']);
    expect([...amountsInText('зарплата 35к')]).toEqual(['35000']);
    expect([...amountsInText('1 250 продукти')]).toContain('1250');
    expect([...amountsInText('1,250')]).toEqual(['1250', '1.25']);
  });
});

describe('parseEntryWithAi', () => {
  it('without a provider falls back to rules', async () => {
    const r = await parseEntryWithAi('продукти 1250 сільпо', ctx, { provider: null });
    expect(r.parser).toBe('rules');
    expect(r.fallback).toBe('no_provider');
    expect(r.entry.kind === 'transaction' && r.entry.categoryId).toBe('cat:Продукти');
    expect(r.calls).toEqual([]);
  });

  it('skips the model for simple entries the rules fully understood', async () => {
    const provider = createFakeAiProvider();
    const r = await parseEntryWithAi('кава 65', ctx, { provider });
    expect(r.fallback).toBe('simple');
    expect(provider.requests).toHaveLength(0);
  });

  it('uses the model for paraphrases and logs the call', async () => {
    const provider = createFakeAiProvider({
      replies: [
        (req) =>
          answer(req, {
            kind: 'income',
            amount: '2000',
            category: 'Подарунки отримані',
            note: 'від мами',
            confidence: 0.93,
          }),
      ],
    });
    let t = 1000;
    const r = await parseEntryWithAi('мама подарувала 2000', ctx, {
      provider,
      now: () => (t += 120),
    });
    expect(r.parser).toBe('ai');
    expect(r.entry).toMatchObject({
      kind: 'transaction',
      type: 'income',
      categoryId: 'cat:Подарунки отримані',
      amount: { kind: 'exact', value: '2000' },
      note: 'від мами',
    });
    expect(r.categorySource).toBe('ai');
    expect(r.confidence).toBe(0.93);
    expect(r.calls).toEqual([
      expect.objectContaining({
        purpose: 'parse_entry',
        provider: 'fake',
        status: 'ok',
        promptVersion: ENTRY_PROMPT_VERSION,
        inputTokens: 100,
        outputTokens: 30,
        latencyMs: 120,
      }),
    ]);
    const req = provider.requests[0];
    expect(extractUntrusted('message', req?.user ?? '')).toBe('мама подарувала 2000');
    expect(req?.user).toContain(UNTRUSTED_OPEN);
    expect(req?.user).not.toContain('cat:'); // реальні id не йдуть у модель
  });

  it('never trusts an amount that is not in the text', async () => {
    const provider = createFakeAiProvider({
      replies: [(req) => answer(req, { amount: '105', category: 'Кафе й ресторани' })],
    });
    const r = await parseEntryWithAi('кава 65 і круасан з собою', ctx, { provider });
    expect(r.entry.kind !== 'error' && r.entry.amount).toEqual({ kind: 'exact', value: '65' });
    expect(r.review).toContain('amount');
    expect(r.confidence).toBeLessThanOrEqual(0.5);
  });

  it('accepts a spelled-out amount but flags it for review', async () => {
    const provider = createFakeAiProvider({
      replies: [
        (req) => answer(req, { amount: '100', category: 'Кафе й ресторани', confidence: 0.9 }),
      ],
    });
    const r = await parseEntryWithAi('сто гривень на каву', ctx, { provider });
    expect(r.entry.kind !== 'error' && r.entry.amount).toEqual({ kind: 'exact', value: '100' });
    expect(r.review).toEqual(['amount']);
  });

  it('keeps «1,250» ambiguous whatever the model says', async () => {
    const provider = createFakeAiProvider({
      replies: [(req) => answer(req, { amount: '1250', category: 'Продукти' })],
    });
    const r = await parseEntryWithAi('1,250 продукти в атб', ctx, { provider });
    expect(r.entry.kind !== 'error' && r.entry.amount.kind).toBe('ambiguous');
  });

  it('retries once on invalid output, then succeeds', async () => {
    const provider = createFakeAiProvider({
      replies: [
        '{"kind":"???"}',
        (req) => answer(req, { kind: 'transfer', amount: '1500', from: 'Приват', to: 'Моно' }),
      ],
    });
    const r = await parseEntryWithAi('з привату на моно 1500', ctx, { provider });
    expect(r.entry).toMatchObject({
      kind: 'transfer',
      fromAccountId: 'privat',
      toAccountId: 'mono',
    });
    expect(r.calls.map((c) => c.status)).toEqual(['invalid', 'ok']);
    expect(provider.requests[1]?.user).toContain('Previous answer was invalid');
  });

  it('falls back to rules after two invalid answers', async () => {
    const provider = createFakeAiProvider({ fallback: 'nope' });
    const r = await parseEntryWithAi('заплатив за світло 1200', ctx, { provider });
    expect(r.parser).toBe('rules');
    expect(r.fallback).toBe('invalid_output');
    expect(r.calls).toHaveLength(2);
    expect(r.entry.kind !== 'error' && r.entry.amount).toEqual({ kind: 'exact', value: '1200' });
  });

  it('falls back to rules when the provider is down (retries live in withRetry, phase 10)', async () => {
    const down = createFakeAiProvider({ fallback: new AiProviderError('unavailable', '503') });
    const r = await parseEntryWithAi('вчора в атб лишив 430', ctx, { provider: down });
    expect(r.fallback).toBe('provider_error');
    expect(r.calls.map((c) => c.status)).toEqual(['error']);
    expect(r.entry.kind === 'transaction' && r.entry.categoryId).toBe('cat:Продукти');

    const auth = createFakeAiProvider({ fallback: new AiProviderError('auth', '401') });
    const r2 = await parseEntryWithAi('вчора в атб лишив 430', ctx, { provider: auth });
    expect(r2.calls).toHaveLength(1);
  });

  it('a user rule beats both the model and the keyword map', async () => {
    const rules: CategoryRule[] = [
      {
        id: 'r1',
        householdId: 'eval',
        pattern: 'кава',
        categoryId: 'cat:Продукти',
        hits: 0,
        updatedAt: '2026-11-24T10:00:00Z',
      },
    ];
    const plain = await parseEntryWithAi('кава 65', { ...ctx, rules }, { provider: null });
    expect(plain.entry.kind === 'transaction' && plain.entry.categoryId).toBe('cat:Продукти');
    expect(plain.categorySource).toBe('rule');
    expect(plain.ruleId).toBe('r1');

    const provider = createFakeAiProvider({
      replies: [(req) => answer(req, { amount: '120', category: 'Кафе й ресторани' })],
    });
    const ai = await parseEntryWithAi('каву в зерні додому 120', { ...ctx, rules }, { provider });
    expect(ai.entry.kind === 'transaction' && ai.entry.categoryId).toBe('cat:Продукти');
    expect(ai.categorySource).toBe('rule');
  });

  it('drops a model category of the wrong kind', async () => {
    const provider = createFakeAiProvider({
      replies: [(req) => answer(req, { kind: 'income', amount: '3000', category: 'Техніка' })],
    });
    const r = await parseEntryWithAi('продав старий телефон 3000', ctx, { provider });
    expect(r.entry).toMatchObject({ kind: 'transaction', type: 'income', categoryId: null });
  });

  it('returns no_amount when neither the model nor rules find a sum', async () => {
    const provider = createFakeAiProvider({ replies: [(req) => answer(req, { kind: 'unknown' })] });
    const r = await parseEntryWithAi('привіт, як справи?', ctx, { provider });
    expect(r.entry).toMatchObject({ kind: 'error', reason: 'no_amount' });
  });
});

describe('eval (SPEC: ≥85% на 50 фразах)', () => {
  it('has 50 phrases in the main set', () => {
    expect(EVAL_PHRASES).toHaveLength(50);
  });

  it('rules fallback alone reaches ≥85% on the main set', async () => {
    const r = await evaluateParser((text, f) =>
      parseEntryWithAi(text, { ...f, baseCurrency: 'UAH' }, { provider: null }),
    );
    expect(r.accuracy).toBeGreaterThanOrEqual(0.85);
  });

  it('a perfect model keeps 100% through the guardrails on both sets', async () => {
    for (const set of [EVAL_PHRASES, EVAL_HOLDOUT]) {
      const provider = createFakeAiProvider({ fallback: oracle(set) });
      const r = await evaluateParser(
        (text, f) => parseEntryWithAi(text, { ...f, baseCurrency: 'UAH' }, { provider }),
        set,
      );
      expect(r.cases.filter((c) => !c.ok)).toEqual([]);
    }
  });
});

describe('OpenRouter provider (fake fetch, без ключа)', () => {
  function fakeFetch(status: number, body: unknown, headers?: HeadersInit) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn: typeof fetch = (url, init) => {
      const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      calls.push({ url: href, init: init ?? {} });
      return Promise.resolve(
        new Response(JSON.stringify(body), headers ? { status, headers } : { status }),
      );
    };
    return { fn, calls };
  }

  it('sends a strict json_schema request at temperature 0 with OpenRouter headers and usage', async () => {
    const f = fakeFetch(200, {
      model: 'openai/gpt-4o-mini',
      choices: [{ message: { content: '{"a":1}' } }],
      usage: { prompt_tokens: 900, completion_tokens: 60, cost: 0.000171 },
    });
    const p = createOpenRouterProvider({ apiKey: 'sk-or-test', fetch: f.fn });
    const res = await p.completeJson({
      purpose: 'parse_entry',
      system: 's',
      user: 'u',
      schemaName: 'x',
      schema: { type: 'object' },
    });
    expect(res).toEqual({
      content: '{"a":1}',
      model: 'openai/gpt-4o-mini',
      usage: { inputTokens: 900, outputTokens: 60, costUsd: 0.000171 },
    });
    const call = f.calls[0];
    expect(call?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(call?.init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'openai/gpt-4o-mini',
      temperature: 0,
      usage: { include: true },
      response_format: { type: 'json_schema', json_schema: { name: 'x', strict: true } },
    });
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer sk-or-test');
    expect(headers['X-Title']).toBe('Crab');
    expect(headers['X-OpenRouter-Title']).toBe('Crab');
    expect(headers['HTTP-Referer']).toBe('https://github.com/meleudas/Crab-');
    expect(p.estimateCostUsd(res.model, res.usage)).toBeCloseTo(0.000171, 6);
  });

  it('prefers usage.cost over the fallback price table', () => {
    expect(
      estimateAiCostUsd('openai/gpt-4o-mini', {
        inputTokens: 1_000_000,
        outputTokens: 0,
        costUsd: 0.01,
      }),
    ).toBe(0.01);
    expect(
      estimateAiCostUsd('openai/gpt-4o-mini', { inputTokens: 900, outputTokens: 60 }),
    ).toBeCloseTo(0.000171, 6);
    expect(estimateAiCostUsd('unknown-model', { inputTokens: 1000 })).toBe(0);
  });

  it('falls back to json_object then raw text when json_schema is rejected', async () => {
    const calls: string[] = [];
    let n = 0;
    const fetchFn: typeof fetch = (_url, init) => {
      n += 1;
      const raw = init?.body;
      const body = JSON.parse(typeof raw === 'string' ? raw : '{}') as {
        response_format?: { type?: string };
      };
      calls.push(body.response_format?.type ?? 'none');
      if (n === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { message: 'json_schema not supported' } }), {
            status: 400,
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'openai/gpt-4o-mini',
            choices: [{ message: { content: 'Here is the data:\n```json\n{"a":2}\n```' } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00001 },
          }),
          { status: 200 },
        ),
      );
    };
    const p = createOpenRouterProvider({ apiKey: 'k', fetch: fetchFn });
    const res = await p.completeJson({
      purpose: 'parse_entry',
      system: 's',
      user: 'u',
      schemaName: 'x',
      schema: { type: 'object' },
    });
    expect(calls).toEqual(['json_schema', 'json_object']);
    expect(res.content).toBe('{"a":2}');
    expect(res.usage.costUsd).toBe(0.00001);
  });

  it.each([
    [429, 'rate_limited'],
    [503, 'unavailable'],
    [401, 'auth'],
    [400, 'bad_request'],
  ])('maps HTTP %i to %s', async (status, kind) => {
    const p = createOpenRouterProvider({ apiKey: 'k', fetch: fakeFetch(status, { error: {} }).fn });
    await expect(
      p.completeJson({ purpose: 'parse_entry', system: '', user: '', schemaName: 'x', schema: {} }),
    ).rejects.toMatchObject({ kind });
  });

  it('chat: окрема модель порадника, інструменти й tool_calls', async () => {
    const f = fakeFetch(200, {
      model: 'openai/gpt-4.1',
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: 'c1', type: 'function', function: { name: 'get_spending', arguments: '{}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 20, cost: 0.00216 },
    });
    const p = createOpenRouterProvider({
      apiKey: 'k',
      fetch: f.fn,
      advisorModel: 'openai/gpt-4.1',
    });
    const res = await p.chat({
      purpose: 'advisor',
      messages: [
        { role: 'system', content: 's' },
        { role: 'assistant', content: null, toolCalls: [{ id: 'x', name: 't', arguments: '{}' }] },
        { role: 'tool', toolCallId: 'x', content: '{}' },
      ],
      tools: [{ name: 'get_spending', description: 'd', parameters: { type: 'object' } }],
    });
    expect(res.toolCalls).toEqual([{ id: 'c1', name: 'get_spending', arguments: '{}' }]);
    const body = JSON.parse(f.calls[0]?.init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'openai/gpt-4.1',
      tool_choice: 'auto',
      usage: { include: true },
    });
    expect(body.messages).toEqual([
      { role: 'system', content: 's' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'x', type: 'function', function: { name: 't', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'x', content: '{}' },
    ]);
    expect(p.estimateCostUsd(res.model, res.usage)).toBeCloseTo(0.00216, 6);
  });

  it('transcribes voice via chat completions with input_audio', async () => {
    const f = fakeFetch(200, {
      model: 'google/gemini-2.5-flash',
      choices: [{ message: { content: ' кава шістдесят п’ять ' } }],
      usage: { prompt_tokens: 80, completion_tokens: 12, cost: 0.00004 },
    });
    const p = createOpenRouterProvider({ apiKey: 'sk-or-test', fetch: f.fn });
    const res = await p.transcribe({
      audio: new Uint8Array([1, 2, 3]),
      mimeType: 'audio/ogg',
      fileName: 'voice.ogg',
      language: 'uk',
      prompt: 'Моно',
    });
    expect(res).toMatchObject({
      text: 'кава шістдесят п’ять',
      model: 'google/gemini-2.5-flash',
      usage: { inputTokens: 80, outputTokens: 12, costUsd: 0.00004 },
    });
    expect(f.calls[0]?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const body = JSON.parse(f.calls[0]?.init.body as string) as {
      model: string;
      usage: unknown;
      messages: { content: { type: string; input_audio?: { format: string; data: string } }[] }[];
    };
    expect(body.model).toBe('google/gemini-2.5-flash');
    expect(body.usage).toEqual({ include: true });
    const audio = body.messages[0]?.content.find((c) => c.type === 'input_audio');
    expect(audio?.input_audio?.format).toBe('ogg');
    expect(typeof audio?.input_audio?.data).toBe('string');
    expect(JSON.stringify(body)).not.toContain('sk-or-test');
  });

  it('extractJsonText and audioFormat helpers', () => {
    expect(extractJsonText('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonText('Sure: {"a":1} done')).toBe('{"a":1}');
    expect(audioFormat('audio/ogg; codecs=opus', 'voice.ogg')).toBe('ogg');
    expect(audioFormat('audio/mpeg', 'a.mp3')).toBe('mp3');
    expect(audioFormat('application/octet-stream', 'voice.wav')).toBe('wav');
  });
});

describe('transcribeVoice', () => {
  it('returns text and a log record; errors are values, not throws', async () => {
    const p = createFakeAiProvider({
      transcripts: ['продукти 640 готівкою', '  ', new AiProviderError('timeout', 't')],
    });
    const audio = { audio: new Uint8Array([0]), mimeType: 'audio/ogg', durationSec: 4 };
    const ok = await transcribeVoice(p, audio);
    expect(ok).toMatchObject({
      ok: true,
      text: 'продукти 640 готівкою',
      call: { purpose: 'transcribe', status: 'ok', audioSeconds: 4 },
    });
    expect(await transcribeVoice(p, audio)).toMatchObject({ ok: false, reason: 'empty' });
    expect(await transcribeVoice(p, audio)).toMatchObject({
      ok: false,
      reason: 'provider_error',
      call: { status: 'error' },
    });
    expect(p.audio[0]?.language).toBe('uk');
  });
});
