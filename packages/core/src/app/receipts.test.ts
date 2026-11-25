import { describe, expect, it } from 'vitest';
import { money } from '../money/money.js';
import { parseLocalDate } from '../time/local-date.js';
import { ValidationError } from './errors.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';
import {
  receiptGroups,
  receiptMismatch,
  receiptSumOk,
  receiptTolerance,
  sha256Hex,
} from './receipts.js';

const NOW = '2026-11-24T08:00:00Z';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

async function setup() {
  const repo = createMemoryRepository({});
  const svc = createFinanceServices(repo, () => NOW);
  const hid = await svc.households.create({ name: 'Дім', displayName: 'Макс' });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
  });
  const food = await svc.categories.create({ householdId: hid, name: 'Продукти' });
  const home = await svc.categories.create({ householdId: hid, name: 'Побут' });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
  });
  return { repo, svc, hid, card, usd, food, home, salary };
}

async function parsedReceipt(
  s: Awaited<ReturnType<typeof setup>>,
  totalMinor: bigint | null = 24552n,
) {
  const r = await s.svc.receipts.start({ householdId: s.hid, image: JPEG, mimeType: 'image/jpeg' });
  return s.svc.receipts.saveParse(r.id, {
    status: 'parsed',
    merchant: 'АТБ',
    totalMinor,
    currency: 'UAH',
    purchasedOn: parseLocalDate('2026-11-23'),
    fiscalNumber: null,
    confidence: 0.9,
    review: [],
    ocrPayload: {},
    items: [
      {
        name: 'Молоко',
        quantity: '2',
        amountMinor: 8000n,
        categoryId: s.food.id,
        categorySource: 'ai',
        needsReview: false,
      },
      {
        name: 'Знижка',
        quantity: null,
        amountMinor: -500n,
        categoryId: s.food.id,
        categorySource: 'ai',
        needsReview: false,
      },
      {
        name: 'Порошок',
        quantity: null,
        amountMinor: 14000n,
        categoryId: s.home.id,
        categorySource: 'ai',
        needsReview: false,
      },
      {
        name: 'Хліб',
        quantity: null,
        amountMinor: 3050n,
        categoryId: null,
        categorySource: null,
        needsReview: true,
      },
    ],
  });
}

describe('суми чека', () => {
  it('допуск округлення: 1 копійка на позицію, від 1 до 10', () => {
    expect(receiptTolerance(0)).toBe(1n);
    expect(receiptTolerance(3)).toBe(3n);
    expect(receiptTolerance(50)).toBe(10n);
    const items = [{ amountMinor: 1000n }, { amountMinor: 1000n }];
    expect(receiptMismatch(2002n, items)).toBe(2n);
    expect(receiptSumOk(2002n, items)).toBe(true);
    expect(receiptSumOk(2003n, items)).toBe(false);
  });

  it('групи за категоріями в порядку першої позиції; залишок — найбільшій групі', () => {
    const groups = receiptGroups(24552n, [
      { amountMinor: 8000n, categoryId: 'food' },
      { amountMinor: -500n, categoryId: 'food' },
      { amountMinor: 3050n, categoryId: 'cafe' },
      { amountMinor: 14000n, categoryId: 'home' },
    ]);
    expect(groups.map((g) => [g.categoryId, g.amountMinor])).toEqual([
      ['food', 7500n],
      ['cafe', 3050n],
      ['home', 14002n],
    ]);
    expect(groups.reduce((s, g) => s + g.amountMinor, 0n)).toBe(24552n);
  });

  it('sha256 у hex', async () => {
    expect(await sha256Hex(new Uint8Array([]))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });
});

describe('сервіс чеків', () => {
  it('start: перевіряє фото, зберігає його за шляхом household/id', async () => {
    const s = await setup();
    await expect(
      s.svc.receipts.start({ householdId: s.hid, image: new Uint8Array(), mimeType: 'image/jpeg' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      s.svc.receipts.start({ householdId: s.hid, image: JPEG, mimeType: 'image/gif' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      s.svc.receipts.start({
        householdId: s.hid,
        image: new Uint8Array(10 * 1024 * 1024 + 1),
        mimeType: 'image/jpeg',
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    const r = await s.svc.receipts.start({
      householdId: s.hid,
      image: JPEG,
      mimeType: 'image/png',
    });
    expect(r.status).toBe('processing');
    expect(r.storagePath).toBe(`${s.hid}/${r.id}.png`);
    expect(s.repo.receiptImages.get(r.storagePath ?? '')).toEqual(JPEG);
    expect(await s.svc.receipts.imageUrl(r.storagePath ?? '')).toContain(r.id);
  });

  it('confirm: один чек → записи за категоріями; повторно — ті самі записи', async () => {
    const s = await setup();
    const r = await parsedReceipt(s);
    const txs = await s.svc.receipts.confirm({ receiptId: r.id, accountId: s.card.id });
    expect(txs.map((t) => [t.categoryId, t.amount.amount, t.localDate, t.source])).toEqual([
      [s.food.id, 7500n, '2026-11-23', 'receipt'],
      [s.home.id, 14002n, '2026-11-23', 'receipt'],
      [null, 3050n, '2026-11-23', 'receipt'],
    ]);
    expect(txs.every((t) => t.receiptId === r.id)).toBe(true);
    expect((await s.svc.receipts.get(r.id))?.status).toBe('saved');
    const again = await s.svc.receipts.confirm({ receiptId: r.id, accountId: s.card.id });
    expect(again.map((t) => t.id)).toEqual(txs.map((t) => t.id));
    expect(await s.svc.receipts.transactions(r.id)).toHaveLength(3);
  });

  it('confirm: правки категорій, суми й дати', async () => {
    const s = await setup();
    const r = await parsedReceipt(s, 30000n);
    await expect(
      s.svc.receipts.confirm({ receiptId: r.id, accountId: s.card.id }),
    ).rejects.toMatchObject({
      field: 'total',
    });
    const hleb = r.items.find((i) => i.name === 'Хліб');
    const txs = await s.svc.receipts.confirm({
      receiptId: r.id,
      accountId: s.card.id,
      items: [{ id: hleb?.id ?? '', categoryId: s.food.id }],
      total: money(24550n, 'UAH'),
      purchasedOn: parseLocalDate('2026-11-24'),
    });
    expect(txs.map((t) => [t.categoryId, t.amount.amount, t.localDate])).toEqual([
      [s.food.id, 10550n, '2026-11-24'],
      [s.home.id, 14000n, '2026-11-24'],
    ]);
  });

  it('confirm: категорія доходу або рахунок в іншій валюті — помилка', async () => {
    const s = await setup();
    const r = await parsedReceipt(s);
    await expect(
      s.svc.receipts.confirm({
        receiptId: r.id,
        accountId: s.card.id,
        items: [{ id: r.items[0]?.id ?? '', categoryId: s.salary.id }],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      s.svc.receipts.confirm({ receiptId: r.id, accountId: s.usd.id }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('дублі: те саме фото або той самий магазин + сума + дата', async () => {
    const s = await setup();
    const first = await parsedReceipt(s);
    await s.svc.receipts.confirm({ receiptId: first.id, accountId: s.card.id });
    const second = await parsedReceipt(s);
    expect((await s.svc.receipts.similar(second.id)).map((x) => [x.id, x.match])).toEqual([
      [first.id, 'image'],
    ]);
    // ще не збережений чек — не дубль
    expect(await s.svc.receipts.similar(first.id)).toEqual([]);
  });

  it('/undo скасовує весь чек; повторний /undo — повертає', async () => {
    const s = await setup();
    const r = await parsedReceipt(s);
    await s.svc.receipts.confirm({ receiptId: r.id, accountId: s.card.id });
    const undone = await s.svc.transactions.undoLastEntry(s.hid);
    expect(undone.kind).toBe('receipt');
    if (undone.kind !== 'receipt') return;
    expect(undone.transactions.every((t) => t.deletedAt !== null)).toBe(true);
    const redo = await s.svc.transactions.undoLastEntry(s.hid);
    if (redo.kind !== 'receipt') throw new Error('expected receipt');
    expect(redo.transactions.every((t) => t.deletedAt === null)).toBe(true);
  });

  it('discard: фото видалено, збережені записи — у кошик', async () => {
    const s = await setup();
    const draft = await parsedReceipt(s);
    await s.svc.receipts.discard(draft.id);
    expect(s.repo.receiptImages.size).toBe(0);
    expect((await s.svc.receipts.get(draft.id))?.status).toBe('discarded');
    const saved = await parsedReceipt(s);
    await s.svc.receipts.confirm({ receiptId: saved.id, accountId: s.card.id });
    await s.svc.receipts.discard(saved.id);
    expect((await s.svc.receipts.transactions(saved.id)).every((t) => t.deletedAt !== null)).toBe(
      true,
    );
  });

  it('saveParse: перевіряє позиції', async () => {
    const s = await setup();
    const r = await s.svc.receipts.start({
      householdId: s.hid,
      image: JPEG,
      mimeType: 'image/jpeg',
    });
    const base = {
      status: 'parsed' as const,
      merchant: null,
      totalMinor: 100n,
      currency: 'UAH' as const,
      purchasedOn: null,
      fiscalNumber: null,
      confidence: null,
      review: [],
      ocrPayload: {},
    };
    const bad = {
      name: 'x',
      quantity: null,
      amountMinor: 0n,
      categoryId: null,
      categorySource: null,
      needsReview: false,
    };
    await expect(s.svc.receipts.saveParse(r.id, { ...base, items: [bad] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      s.svc.receipts.saveParse(r.id, { ...base, totalMinor: -1n, items: [] }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('денний ліміт AI', () => {
  it('за замовчуванням 1 $; owner змінює в межах 0–1000', async () => {
    const s = await setup();
    expect(await s.svc.households.aiUsage(s.hid)).toMatchObject({ spentUsd: 0, limitUsd: 1 });
    s.repo.recordAiCost(s.hid, 0.25);
    await s.svc.households.setAiDailyLimit(s.hid, 0.5);
    expect(await s.svc.households.aiUsage(s.hid)).toMatchObject({ spentUsd: 0.25, limitUsd: 0.5 });
    await expect(s.svc.households.setAiDailyLimit(s.hid, -1)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(s.svc.households.setAiDailyLimit(s.hid, 1001)).rejects.toBeInstanceOf(
      ValidationError,
    );
  });
});
