import { sha256Hex, type CategoryRule } from '@crab/core';
import { describe, expect, it } from 'vitest';
import { evalFixture } from './eval/fixture.js';
import { createFakeAiProvider } from './fake.js';
import type { JsonCompletionRequest } from './provider.js';
import {
  contentHashOfText,
  createMemoryAiParseCache,
  decodeCachedValue,
  encodeCachedValue,
  normalizeEntryText,
  parseEntryWithAiCached,
  parseReceiptWithAiCached,
  rulesVersion,
} from './parse-cache.js';

const fx = evalFixture();
const ctx = { ...fx, baseCurrency: 'UAH' as const };
const IMAGE = { data: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: 'image/jpeg' };

function answer(
  req: JsonCompletionRequest,
  o: { kind?: string; amount?: string; category?: string; note?: string; confidence?: number },
): string {
  const alias = (prefix: 'a' | 'c', name: string | undefined) => {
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
    kind: o.kind ?? 'income',
    amount: o.amount ?? '2000',
    currency: null,
    date: null,
    category_id: alias('c', o.category),
    account_id: null,
    from_account_id: null,
    to_account_id: null,
    merchant: null,
    note: o.note ?? 'від мами',
    confidence: o.confidence ?? 0.93,
  });
}

const receiptRaw = JSON.stringify({
  is_receipt: true,
  merchant: 'АТБ',
  date: '2026-11-24',
  currency: 'UAH',
  total: '100.00',
  fiscal_number: '30001234',
  items: [{ name: 'Хліб', quantity: null, amount: '100.00', category_id: null, uncertain: false }],
  uncertain_fields: [],
  confidence: 0.9,
});

describe('normalize + hashes', () => {
  it('однаковий текст з різним регістром і пробілами має один хеш', async () => {
    expect(normalizeEntryText('  Кава   65\n')).toBe('кава 65');
    expect(await contentHashOfText('Кава  65')).toBe(await contentHashOfText('кава 65'));
    expect(await contentHashOfText('кава 65')).not.toBe(await contentHashOfText('кава 66'));
  });

  it('версія правил змінюється після навчання категорії', async () => {
    const rule = (pattern: string, categoryId: string): CategoryRule => ({
      id: pattern,
      householdId: 'eval',
      pattern,
      categoryId,
      hits: 0,
      updatedAt: '',
    });
    const food = fx.categories.find((c) => c.name === 'Продукти');
    const cafe = fx.categories.find((c) => c.name === 'Кафе й ресторани') ?? food;
    expect(food).toBeDefined();
    expect(cafe).toBeDefined();
    if (!food || !cafe) return;
    const v1 = await rulesVersion({ rules: [rule('кава', food.id)], categories: fx.categories });
    const v2 = await rulesVersion({ rules: [rule('кава', cafe.id)], categories: fx.categories });
    expect(v1).not.toBe(v2);
    expect(v1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('кодує bigint у JSON і відновлює', () => {
    const encoded = encodeCachedValue({ totalMinor: 10000n, items: [{ amountMinor: -50n }] });
    expect(JSON.parse(JSON.stringify(encoded))).toEqual(encoded);
    const decoded = decodeCachedValue(JSON.parse(JSON.stringify(encoded))) as {
      totalMinor: bigint;
      items: { amountMinor: bigint }[];
    };
    expect(decoded.totalMinor).toBe(10000n);
    expect(decoded.items[0]?.amountMinor).toBe(-50n);
  });
});

describe('parseEntryWithAiCached', () => {
  const cacheDeps = {
    userId: 'user-1',
    householdId: 'eval',
    model: 'fake-parse',
  };

  it('друга ідентична фраза не кличе модель; інший користувач — так', async () => {
    const provider = createFakeAiProvider({
      fallback: (req) =>
        answer(req, { kind: 'income', amount: '2000', category: 'Подарунки отримані' }),
    });
    const store = createMemoryAiParseCache();
    const first = await parseEntryWithAiCached('мама подарувала 2000', ctx, {
      provider,
      store,
      ...cacheDeps,
    });
    expect(first.parser).toBe('ai');
    expect(provider.requests).toHaveLength(1);

    const second = await parseEntryWithAiCached('  Мама подарувала 2000 ', ctx, {
      provider,
      store,
      ...cacheDeps,
    });
    expect(second.parser).toBe('ai');
    expect(second.entry).toEqual(first.entry);
    expect(second.calls).toEqual([]);
    expect(provider.requests).toHaveLength(1);

    await parseEntryWithAiCached('мама подарувала 2000', ctx, {
      provider,
      store,
      ...cacheDeps,
      userId: 'user-2',
    });
    expect(provider.requests).toHaveLength(2);
  });

  it('простий запис правилами не пишеться в кеш (модель і так не кликали)', async () => {
    const provider = createFakeAiProvider();
    const store = createMemoryAiParseCache();
    const r = await parseEntryWithAiCached('кава 65', ctx, { provider, store, ...cacheDeps });
    expect(r.fallback).toBe('simple');
    expect(store.size).toBe(0);
    expect(provider.requests).toHaveLength(0);
  });

  it('після зміни правила той самий текст знову йде в модель', async () => {
    const provider = createFakeAiProvider({
      fallback: (req) =>
        answer(req, { kind: 'income', amount: '2000', category: 'Подарунки отримані' }),
    });
    const store = createMemoryAiParseCache();
    await parseEntryWithAiCached('мама подарувала 2000', ctx, { provider, store, ...cacheDeps });
    const food = fx.categories.find((c) => c.name === 'Продукти');
    expect(food).toBeDefined();
    if (!food) return;
    const rule: CategoryRule = {
      id: 'r1',
      householdId: 'eval',
      pattern: 'мама',
      categoryId: food.id,
      hits: 0,
      updatedAt: '',
    };
    await parseEntryWithAiCached(
      'мама подарувала 2000',
      { ...ctx, rules: [rule] },
      {
        provider,
        store,
        ...cacheDeps,
      },
    );
    expect(provider.requests).toHaveLength(2);
  });
});

describe('parseReceiptWithAiCached', () => {
  it('другий показ того самого фото не кличе vision', async () => {
    const provider = createFakeAiProvider({ replies: [receiptRaw, receiptRaw] });
    const store = createMemoryAiParseCache();
    const hash = await sha256Hex(IMAGE.data);
    const ctxR = { today: fx.today, baseCurrency: 'UAH' as const, categories: fx.categories };
    const deps = { provider, store, userId: 'user-1', householdId: 'eval', model: 'fake-vision' };
    const first = await parseReceiptWithAiCached({ ...IMAGE, hash }, ctxR, deps);
    expect(first.ok).toBe(true);
    const second = await parseReceiptWithAiCached({ ...IMAGE, hash }, ctxR, deps);
    expect(second.ok).toBe(true);
    expect(provider.requests).toHaveLength(1);
    if (first.ok && second.ok) expect(second.receipt.totalMinor).toBe(first.receipt.totalMinor);
  });
});
