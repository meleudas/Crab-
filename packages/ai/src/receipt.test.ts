import type { CategoryRule } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { evalFixture } from './eval/fixture.js';
import { SYNTHETIC_RECEIPTS, evaluateSyntheticReceipts, scoreReceipt } from './eval/receipts.js';
import { createFakeAiProvider } from './fake.js';
import { createOpenRouterProvider } from './openrouter.js';
import { AiProviderError, type JsonCompletionRequest } from './provider.js';
import {
  checkReceiptShape,
  decimalToMinor,
  parseReceiptWithAi,
  validateReceipt,
} from './receipt-parser.js';
import { RECEIPT_PROMPT_VERSION, buildReceiptPrompt } from './receipt-prompt.js';

const fx = evalFixture();
const ctx = { today: fx.today, baseCurrency: 'UAH' as const, categories: fx.categories };
const IMAGE = { data: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' };

function raw(o: Record<string, unknown> = {}) {
  return {
    is_receipt: true,
    merchant: 'АТБ',
    date: '2026-11-24',
    currency: 'UAH',
    total: '100.00',
    fiscal_number: ' 3000 1234 ',
    items: [
      { name: 'Хліб', quantity: null, amount: '100.00', category_id: null, uncertain: false },
    ],
    uncertain_fields: [],
    confidence: 0.9,
    ...o,
  };
}

const item = (
  name: string,
  amount: string,
  category_id: string | null = null,
  uncertain = false,
) => ({
  name,
  quantity: null,
  amount,
  category_id,
  uncertain,
});

function parse(o: Record<string, unknown>, rules: CategoryRule[] = []) {
  const { aliases } = buildReceiptPrompt(ctx);
  const shape = checkReceiptShape(JSON.stringify(raw(o)));
  if (!shape) throw new Error('bad shape');
  return validateReceipt(shape, aliases, { ...ctx, rules });
}

const alias = (name: string) =>
  buildReceiptPrompt(ctx)
    .user.split('\n')
    .find((l) => l.split(' | ')[1]?.endsWith(name))
    ?.split(' | ')[0] ?? null;

describe('decimalToMinor', () => {
  it.each([
    ['245.50', 24550n],
    ['245,5', 24550n],
    ['-12.50', -1250n],
    ['1 250.00', 125000n],
    ['69.675', 6968n], // третій знак — half-up
    ['69.674', 6967n],
    ['-0.005', -1n],
    ['12', 1200n],
  ])('%s → %s', (v, minor) => {
    expect(decimalToMinor(v, 'UAH')).toBe(minor);
  });
  it.each(['', 'abc', '1.2.3', '12e3'])('%s → null', (v) => {
    expect(decimalToMinor(v, 'UAH')).toBeNull();
  });
});

describe('validateReceipt', () => {
  it('категорії: правило користувача > AI > ключові слова', () => {
    const rule: CategoryRule = {
      id: 'r1',
      householdId: 'eval',
      pattern: 'молоко',
      categoryId: 'cat:Кафе й ресторани',
      hits: 0,
      updatedAt: '',
    };
    const r = parse(
      {
        total: '300.00',
        items: [
          item('Молоко 2,5%', '100.00', alias('Продукти')),
          item('Порошок пральний', '100.00', alias('Побутові товари')),
          item('Ліки від кашлю аптека', '100.00', null),
        ],
      },
      [rule],
    );
    expect(r?.items.map((i) => [i.categoryId, i.categorySource])).toEqual([
      ['cat:Кафе й ресторани', 'rule'],
      ['cat:Побутові товари', 'ai'],
      [expect.any(String), 'keywords'],
    ]);
  });

  it('аліас доходу або невідомий — не приймаємо', () => {
    const r = parse({ items: [item('Хліб', '100.00', 'c999')] });
    expect(r?.items[0]?.categorySource).not.toBe('ai');
  });

  it('немає суми → сума позицій і позначка; розбіжність → total на перевірку', () => {
    const missing = parse({ total: null, items: [item('a', '10.00'), item('b', '5.50')] });
    expect(missing?.totalMinor).toBe(1550n);
    expect(missing?.review).toContain('total');
    const off = parse({ total: '20.00', items: [item('a', '10.00')] });
    expect(off?.totalMinor).toBe(2000n);
    expect(off?.review).toContain('total');
    const tolerance = parse({
      total: '20.01',
      items: [item('a', '10.00'), item('b', '10.00')],
    });
    expect(tolerance?.review).not.toContain('total');
  });

  it('знижка — відʼємний рядок; нульовий і нечитабельний рядок — пропуск з позначкою', () => {
    const r = parse({
      total: '95.00',
      items: [item('Хліб', '100.00'), item('Знижка', '-5.00'), item('?', 'xx'), item('Пакет', '0')],
    });
    expect(r?.items.map((i) => i.amountMinor)).toEqual([10000n, -500n]);
    expect(r?.review).toContain('items');
  });

  it('дата з майбутнього або давніша за рік → сьогодні з позначкою', () => {
    expect(parse({ date: '2026-12-31' })?.purchasedOn).toBe(fx.today);
    expect(parse({ date: '2024-01-01' })?.review).toContain('date');
    expect(parse({ date: '2026-11-25' })?.purchasedOn).toBe('2026-11-25'); // +1 день (часові зони)
    expect(parse({ date: null })?.review).toContain('date');
  });

  it('магазин і фіскальний номер чистимо; is_receipt=false → null', () => {
    const r = parse({ merchant: '  АТБ   Маркет ', fiscal_number: ' 3000 1234 ' });
    expect(r?.merchant).toBe('АТБ Маркет');
    expect(r?.fiscalNumber).toBe('30001234');
    expect(parse({ merchant: '' })?.review).toContain('merchant');
    expect(parse({ is_receipt: false })).toBeNull();
  });

  it('невідома валюта → базова; uncertain рядка → needsReview', () => {
    const r = parse({ currency: 'XYZ', items: [item('Хліб', '100.00', null, true)] });
    expect(r?.currency).toBe('UAH');
    expect(r?.items[0]?.needsReview).toBe(true);
    expect(r?.review).toContain('items');
  });

  it('зламана форма відповіді → checkReceiptShape null', () => {
    expect(checkReceiptShape('not json')).toBeNull();
    expect(checkReceiptShape(JSON.stringify({ is_receipt: true }))).toBeNull();
  });
});

describe('parseReceiptWithAi', () => {
  it('фото йде в запит; виклик записано з prompt_version', async () => {
    const ai = createFakeAiProvider({ replies: [JSON.stringify(raw())] });
    const r = await parseReceiptWithAi(IMAGE, ctx, { provider: ai });
    expect(r.ok).toBe(true);
    expect(ai.requests[0]?.images).toEqual([IMAGE]);
    expect(ai.requests[0]?.purpose).toBe('parse_receipt');
    expect(r.calls).toEqual([
      expect.objectContaining({
        purpose: 'parse_receipt',
        status: 'ok',
        promptVersion: RECEIPT_PROMPT_VERSION,
      }),
    ]);
  });

  it('невалідна відповідь → повтор; двічі — invalid', async () => {
    const ok = await parseReceiptWithAi(IMAGE, ctx, {
      provider: createFakeAiProvider({ replies: ['{}', JSON.stringify(raw())] }),
    });
    expect(ok.ok).toBe(true);
    expect(ok.calls.map((c) => c.status)).toEqual(['invalid', 'ok']);
    const bad = await parseReceiptWithAi(IMAGE, ctx, {
      provider: createFakeAiProvider({ replies: ['{}', '[]'] }),
    });
    expect(bad).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('не чек → not_receipt без повтору; збій провайдера → unavailable', async () => {
    const ai = createFakeAiProvider({
      replies: [JSON.stringify(raw({ is_receipt: false, items: [] }))],
    });
    const r = await parseReceiptWithAi(IMAGE, ctx, { provider: ai });
    expect(r).toMatchObject({ ok: false, reason: 'not_receipt' });
    expect(ai.requests).toHaveLength(1);
    const down = await parseReceiptWithAi(IMAGE, ctx, {
      provider: createFakeAiProvider({
        replies: [new AiProviderError('timeout', 't'), new AiProviderError('timeout', 't')],
      }),
    });
    expect(down).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(down.calls.every((c) => c.status === 'error')).toBe(true);
    const auth = createFakeAiProvider({ replies: [new AiProviderError('auth', 'no key')] });
    await parseReceiptWithAi(IMAGE, ctx, { provider: auth });
    expect(auth.requests).toHaveLength(1); // auth не повторюємо
  });
});

describe('eval чеків', () => {
  it('синтетичний набір (10 чеків) проходить конвеєр на 100%', async () => {
    expect(SYNTHETIC_RECEIPTS).toHaveLength(10);
    const report = await evaluateSyntheticReceipts(fx.categories, fx.today);
    expect(report.cases.filter((c) => !c.ok)).toEqual([]);
    expect(report.accuracy).toBe(1);
    expect(report.cases.find((c) => c.id === 'total-missing')?.review).toContain('total');
    expect(report.cases.find((c) => c.id === 'uncertain-line')?.review).toContain('items');
  });

  it('оцінка помічає неправильні поля', () => {
    const res = scoreReceipt(
      'x',
      { ok: false, reason: 'unavailable', calls: [] },
      { merchant: 'АТБ', date: '2026-11-24', total: '10.00' },
      fx.categories,
    );
    expect(res.wrong).toEqual(['unavailable']);
  });
});

describe('OpenRouter vision-запит', () => {
  it('фото як data URL з detail high, модель чеків, без ключа в тексті', async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchFn: typeof fetch = (url, init) => {
      calls.push({
        url: url instanceof URL ? url.href : typeof url === 'string' ? url : url.url,
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'gpt-4.1-mini-2025-04-14',
            choices: [{ message: { content: '{}' } }],
            usage: { prompt_tokens: 1500, completion_tokens: 300 },
          }),
          { status: 200 },
        ),
      );
    };
    const p = createOpenRouterProvider({ apiKey: 'sk-test', fetch: fetchFn });
    const req: JsonCompletionRequest = {
      purpose: 'parse_receipt',
      system: 's',
      user: 'u',
      schemaName: 'x',
      schema: {},
      images: [IMAGE],
    };
    await p.completeJson(req);
    const body = JSON.parse(calls[0]?.body ?? '{}') as {
      model: string;
      messages: { role: string; content: unknown }[];
    };
    expect(body.model).toBe('google/gemma-3-12b-it');
    expect(body.messages[1]?.content).toEqual([
      { type: 'text', text: 'u' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/', detail: 'high' } },
    ]);
    expect(calls[0]?.body).not.toContain('sk-test');
  });
});
