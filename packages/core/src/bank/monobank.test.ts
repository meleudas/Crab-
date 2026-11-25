/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MCC_CATEGORIES,
  STATEMENT_WINDOW_SEC,
  advanceStatementCursor,
  bankClientFromClientInfo,
  categoryForMcc,
  currencyFromIsoNumeric,
  importEtaMinutes,
  importProgress,
  looksLikeMonobankToken,
  nextStatementWindow,
  normalizeStatementItem,
  parseWebhookEvent,
  type MonoStatementItem,
} from '../index.js';

const seedSql = readFileSync(
  join(import.meta.dirname, '../../../../supabase/migrations/20261124110200_phase1_auth_rpc.sql'),
  'utf8',
);
const seeded = JSON.parse(/\$json\$\s*(\[[\s\S]*?\])\s*\$json\$/.exec(seedSql)?.[1] ?? '[]') as {
  name: string;
  children: string[];
}[];

describe('MCC → категорія', () => {
  it('типові коди', () => {
    expect(categoryForMcc(5411)).toEqual(['Їжа', 'Продукти']);
    expect(categoryForMcc(5814)).toEqual(['Їжа', 'Кафе й ресторани']);
    expect(categoryForMcc(4121)).toEqual(['Транспорт', 'Таксі']);
    expect(categoryForMcc(5912)).toEqual(["Здоров'я", 'Аптека']);
    expect(categoryForMcc(4814)).toEqual(["Зв'язок і підписки", "Мобільний зв'язок та інтернет"]);
    expect(categoryForMcc(3005)).toEqual(['Розваги та відпочинок', 'Подорожі']);
    expect(categoryForMcc(5999)).toEqual(['Покупки']);
  });

  it('перекази, готівка й невідомі коди — без категорії', () => {
    expect(categoryForMcc(4829)).toBeNull();
    expect(categoryForMcc(6011)).toBeNull();
    expect(categoryForMcc(1)).toBeNull();
    expect(categoryForMcc(null)).toBeNull();
  });

  it('кожен шлях існує серед системних категорій (сід міграції)', () => {
    expect(seeded.length).toBeGreaterThan(10);
    for (const { path } of MCC_CATEGORIES) {
      const parent = seeded.find((c) => c.name === path[0]);
      expect(parent, path.join('/')).toBeDefined();
      if (path[1]) expect(parent?.children, path.join('/')).toContain(path[1]);
    }
  });
});

describe('client-info → картки й банки', () => {
  it('валюти за ISO 4217, назви, банки', () => {
    const draft = bankClientFromClientInfo({
      clientId: 'c1',
      name: 'Іван',
      accounts: [
        {
          id: 'a1',
          balance: 123456,
          currencyCode: 980,
          type: 'black',
          maskedPan: ['537541******1234'],
        },
        { id: 'a2', balance: 500, currencyCode: 840, type: 'white', maskedPan: [] },
        { id: 'a3', balance: 1, currencyCode: 826, type: 'black' },
      ],
      jars: [{ id: 'j1', title: 'На відпустку', currencyCode: 980, balance: 1000 }],
    });
    expect(draft.accounts.map((a) => [a.externalId, a.kind, a.currency, a.title])).toEqual([
      ['a1', 'card', 'UAH', 'Моно · Чорна картка ·1234'],
      ['a2', 'card', 'USD', 'Моно · Біла картка USD'],
      ['a3', 'card', null, 'Моно · Чорна картка GBP'],
      ['j1', 'jar', 'UAH', 'Банка «На відпустку»'],
    ]);
    expect(currencyFromIsoNumeric(978)).toBe('EUR');
    expect(currencyFromIsoNumeric(1)).toBeNull();
  });
});

describe('операція виписки → payload сервера', () => {
  const item: MonoStatementItem = {
    id: 'ZuHWzqkKGVo=',
    time: 1764000000,
    description: '  Сільпо   ',
    mcc: 5411,
    hold: true,
    amount: -12550,
    operationAmount: -12550,
    currencyCode: 980,
    balance: 1000000,
    comment: '',
  };

  it('копійки, знак, час, MCC-категорія для витрат', () => {
    expect(normalizeStatementItem(item)).toEqual({
      id: 'ZuHWzqkKGVo=',
      time: '2025-11-24T16:00:00.000Z',
      amount: -12550,
      operation_amount: -12550,
      operation_currency: 'UAH',
      hold: true,
      balance: 1000000,
      mcc: 5411,
      description: 'Сільпо',
      comment: null,
      category_path: ['Їжа', 'Продукти'],
    });
  });

  it('надходження без MCC-категорії', () => {
    expect(normalizeStatementItem({ ...item, amount: 5000 }).category_path).toBeNull();
  });

  it('вебхук: валідний і биті payload', () => {
    expect(
      parseWebhookEvent({ type: 'StatementItem', data: { account: 'a1', statementItem: item } }),
    ).toEqual({ account: 'a1', item });
    expect(parseWebhookEvent({ type: 'Other', data: {} })).toBeNull();
    expect(
      parseWebhookEvent({
        type: 'StatementItem',
        data: { account: 'a1', statementItem: { id: 1 } },
      }),
    ).toBeNull();
    expect(parseWebhookEvent(null)).toBeNull();
  });

  it('токен: базова перевірка формату', () => {
    expect(looksLikeMonobankToken('u3AulkpZFI1lIuGsik6vuPsVWqN7GoWs6o_MO2sdf301')).toBe(true);
    expect(looksLikeMonobankToken('short')).toBe(false);
    expect(looksLikeMonobankToken('has spaces in the token value here')).toBe(false);
  });
});

describe('вікна виписки й прогрес', () => {
  const fromAt = '2026-08-25T00:00:00Z';
  const toAt = '2026-11-25T00:00:00Z';

  it('вікно ≤ 31 доби від курсора назад, не раніше from_at', () => {
    const w = nextStatementWindow(fromAt, toAt);
    expect(w.to - w.from).toBe(STATEMENT_WINDOW_SEC);
    const last = nextStatementWindow(fromAt, '2026-09-01T00:00:00Z');
    expect(new Date(last.from * 1000).toISOString()).toBe('2026-08-25T00:00:00.000Z');
  });

  it('повна сторінка (500) → курсор на найстаршу операцію; інакше — на початок вікна', () => {
    const w = nextStatementWindow(fromAt, toAt);
    const items = Array.from({ length: 500 }, (_, i) => ({
      id: `i${String(i)}`,
      time: w.to - 100 - i,
      amount: -1,
    }));
    const page = advanceStatementCursor(w, fromAt, items);
    expect(page).toEqual({ cursorAt: new Date((w.to - 599) * 1000).toISOString(), done: false });
    const short = advanceStatementCursor(w, fromAt, items.slice(0, 3));
    expect(short.cursorAt).toBe(new Date(w.from * 1000).toISOString());
    const lastWindow = nextStatementWindow(fromAt, '2026-09-01T00:00:00Z');
    expect(advanceStatementCursor(lastWindow, fromAt, []).done).toBe(true);
  });

  it('500 операцій в одну секунду не зациклюють імпорт', () => {
    const w = { from: 1000, to: 5000 };
    const same = Array.from({ length: 500 }, (_, i) => ({ id: String(i), time: 5000, amount: -1 }));
    expect(advanceStatementCursor(w, new Date(0), same).cursorAt).toBe(
      new Date(4999 * 1000).toISOString(),
    );
  });

  it('прогрес і орієнтовний час', () => {
    expect(importProgress({ fromAt, toAt, cursorAt: toAt, status: 'queued' })).toBe(0);
    expect(importProgress({ fromAt, toAt, cursorAt: fromAt, status: 'queued' })).toBe(1);
    expect(importProgress({ fromAt, toAt, cursorAt: toAt, status: 'done' })).toBe(1);
    expect(importEtaMinutes([{ fromAt, cursorAt: toAt, status: 'queued' }])).toBe(3);
    expect(importEtaMinutes([{ fromAt, cursorAt: toAt, status: 'done' }])).toBe(0);
  });
});
