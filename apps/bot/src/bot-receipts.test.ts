import { writeFileSync } from 'node:fs';
import { AiProviderError, type JsonCompletionRequest, createFakeAiProvider } from '@crab/ai';
import { describe, expect, it } from 'vitest';
import { CHAT, createHarness, plain } from './harness.test-utils.js';

interface Line {
  name: string;
  amount: string;
  category?: string | null;
  quantity?: string | null;
  uncertain?: boolean;
}

/** Відповідь «vision-моделі» за схемою чека; аліаси категорій беремо з промпту за назвою. */
function receipt(o: {
  merchant?: string | null;
  date?: string | null;
  total?: string | null;
  items: Line[];
  isReceipt?: boolean;
  uncertain?: string[];
  confidence?: number;
}) {
  return (req: JsonCompletionRequest) => {
    expect(req.purpose).toBe('parse_receipt');
    expect(req.images).toHaveLength(1);
    const alias = (name: string | null | undefined) =>
      name
        ? (req.user
            .split('\n')
            .find((l) => l.split(' | ')[1] === name || l.split(' | ')[1]?.endsWith(`/ ${name}`))
            ?.split(' | ')[0] ?? null)
        : null;
    return JSON.stringify({
      is_receipt: o.isReceipt ?? true,
      merchant: o.merchant === undefined ? 'АТБ' : o.merchant,
      date: o.date === undefined ? '2026-11-24' : o.date,
      currency: 'UAH',
      total: o.total === undefined ? null : o.total,
      fiscal_number: '3000123456',
      items: o.items.map((i) => ({
        name: i.name,
        quantity: i.quantity ?? null,
        amount: i.amount,
        category_id: alias(i.category),
        uncertain: i.uncertain ?? false,
      })),
      uncertain_fields: o.uncertain ?? [],
      confidence: o.confidence ?? 0.92,
    });
  };
}

const ATB = receipt({
  total: '245.52',
  items: [
    { name: 'Молоко 2,5% 0,9л', amount: '80.00', quantity: '2', category: 'Продукти' },
    { name: 'Знижка', amount: '-5.00', category: 'Продукти' },
    { name: 'Кава капучино', amount: '30.50', category: 'Кафе й ресторани' },
    { name: 'Порошок пральний', amount: '140.00', category: 'Побут' },
  ],
});

async function setup(replies: ((r: JsonCompletionRequest) => string)[], clock?: () => string) {
  const ai = createFakeAiProvider({ replies });
  const h = await createHarness({ ai, ...(clock ? { clock } : {}) });
  const household = await h.svc.categories.create({
    householdId: h.hid,
    name: 'Побут',
    icon: '🧴',
  });
  await h.link();
  return { h, ai, household };
}

describe('фото чека (фаза 6)', () => {
  it('один чек → кілька записів за категоріями; без «Зберегти» нічого не записано', async () => {
    const { h, household } = await setup([ATB]);
    const card = await h.photo();
    const text = plain(card?.text ?? '');
    expect(text).toContain('🧾 Чек · АТБ · 245,52 грн');
    expect(text).toContain('🍽️ Їжа › Продукти — 75 грн');
    expect(text).toContain('🍽️ Їжа › Кафе й ресторани — 30,50 грн');
    expect(text).toContain('🧴 Побут — 140,02 грн'); // залишок округлення — найбільшій групі
    expect(text).toContain('• Молоко 2,5% 0,9л ×2 — 80 грн');
    expect(h.buttons(card)).toContain('✅ Зберегти');
    // фото збережено в приватному сховищі, транзакцій ще немає
    expect(h.mem.repo.receiptImages.size).toBe(1);
    expect(h.mem.repo.transactions).toHaveLength(0);

    const saved = await h.click('✅ Зберегти');
    expect(plain(saved?.text ?? '')).toContain('✅ Чек збережено: 3 записи');
    const txs = h.mem.repo.transactions.filter((t) => t.deletedAt === null);
    expect(txs.map((t) => [t.categoryId, t.amount.amount])).toEqual([
      [h.groceries.id, 7500n],
      [h.cafe.id, 3050n],
      [household.id, 14002n],
    ]);
    expect(txs.every((t) => t.receiptId === h.mem.repo.receipts[0]?.id)).toBe(true);
    expect(h.mem.repo.receipts[0]?.status).toBe('saved');
    expect(h.mem.llmCalls.map((c) => [c.purpose, c.accepted, c.corrected])).toEqual([
      ['parse_receipt', true, false],
    ]);
  });

  it('змінив категорію позиції → групи перераховано, правило запамʼятовано (особисте)', async () => {
    const { h, household } = await setup([ATB]);
    await h.photo();
    await h.click('✏️ Категорії позицій');
    await h.click('3. Кава капучино · Кафе й ресторани');
    await h.click('🍽️ Їжа ›');
    const back = await h.click('Продукти');
    expect(plain(back?.text ?? '')).toContain('🍽️ Їжа › Продукти — 105,50 грн');
    expect(plain(back?.text ?? '')).toContain('• Кава капучино — 30,50 грн ✏️');
    await h.click('← Готово');
    const saved = await h.click('✅ Зберегти');
    expect(plain(saved?.text ?? '')).toContain('🧠 Запамʼятав: «кава» → 🍽️ Їжа › Продукти');
    const txs = h.mem.repo.transactions.filter((t) => t.deletedAt === null);
    expect(txs.map((t) => [t.categoryId, t.amount.amount])).toEqual([
      [h.groceries.id, 10550n],
      [household.id, 14002n],
    ]);
    expect(h.mem.llmCalls[0]?.corrected).toBe(true);
  });

  it('сума позицій не сходиться → «Зберегти» немає; «Взяти суму позицій» знімає блок', async () => {
    const { h } = await setup([
      receipt({
        total: '300.00',
        items: [
          { name: 'Хліб', amount: '30.00', category: 'Продукти' },
          { name: 'Сир', amount: '200.00', category: 'Продукти' },
        ],
      }),
    ]);
    const card = await h.photo();
    expect(plain(card?.text ?? '')).toContain('⛔ Сума позицій 230 грн ≠ сума чека 300 грн');
    expect(h.buttons(card)).not.toContain('✅ Зберегти');
    const fixed = await h.click('🧮 Взяти суму позицій');
    expect(plain(fixed?.text ?? '')).toContain('🧾 Чек · АТБ · 230 грн');
    await h.click('✅ Зберегти');
    expect(h.mem.repo.transactions.filter((t) => t.deletedAt === null)).toHaveLength(1);
  });

  it('суму чека можна ввести вручну', async () => {
    const { h } = await setup([
      receipt({ total: null, items: [{ name: 'Бензин А-95', amount: '1250.00' }] }),
    ]);
    const card = await h.photo();
    expect(plain(card?.text ?? '')).toContain('⚠️ Потребує уточнення: суму');
    await h.click('💵 Сума');
    const after = await h.say('1 250');
    expect(plain(after?.text ?? '')).toContain('🧾 Чек · АТБ · 1 250 грн');
    await h.click('✅ Зберегти');
    const [t] = h.mem.repo.transactions;
    expect(t?.amount.amount).toBe(125000n);
    expect(t?.categoryId).toBeNull();
  });

  it('дубль чека — попередження, але зберегти можна', async () => {
    const { h } = await setup([ATB, ATB, ATB]);
    await h.photo();
    await h.click('✅ Зберегти');
    const again = await h.photo('p2', new Uint8Array([0xff, 0xd8, 9, 9])); // інше фото того самого чека
    expect(plain(again?.text ?? '')).toContain('⚠️ Схожий чек уже є: АТБ');
    expect(h.buttons(again)).toContain('✅ Зберегти все одно');
    await h.click('✅ Зберегти все одно');
    expect(h.mem.repo.transactions.filter((t) => t.deletedAt === null)).toHaveLength(6);

    const same = await h.photo('p1'); // те саме фото
    expect(plain(same?.text ?? '')).toContain('(те саме фото)');
  });

  it('скасувати → нічого не збережено, фото видалено', async () => {
    const { h } = await setup([ATB]);
    await h.photo();
    const done = await h.click('❌ Скасувати');
    expect(done?.text).toContain('фото видалено');
    expect(h.mem.repo.receiptImages.size).toBe(0);
    expect(h.mem.repo.receipts[0]?.status).toBe('discarded');
    expect(h.mem.repo.transactions).toHaveLength(0);
  });

  it('/undo скасовує весь чек одним кроком і повторним — повертає', async () => {
    const { h } = await setup([ATB]);
    await h.photo();
    await h.click('✅ Зберегти');
    const undo = await h.say('/undo');
    expect(plain(undo?.text ?? '')).toBe('↩️ Скасовано: чек АТБ на 245,52 грн (3 записи).');
    expect(h.mem.repo.transactions.every((t) => t.deletedAt !== null)).toBe(true);
    const redo = await h.say('/undo');
    expect(redo?.text).toContain('↩️ Відновлено');
    expect(h.mem.repo.transactions.every((t) => t.deletedAt === null)).toBe(true);
  });

  it('не чек / AI недоступний — пояснення, фото не зберігається', async () => {
    const { h } = await setup([
      receipt({ isReceipt: false, items: [] }),
      () => {
        throw new AiProviderError('unavailable', 'boom');
      },
      () => {
        throw new AiProviderError('unavailable', 'boom');
      },
    ]);
    expect((await h.photo())?.text).toContain('не бачу чека');
    expect((await h.photo('p2'))?.text).toContain('Не вдалося розпізнати чек');
    expect(h.mem.repo.receiptImages.size).toBe(0);
    expect(h.mem.repo.transactions).toHaveLength(0);
  });

  it('бюджет у картці збереження — лише при перетині порогу', async () => {
    const { h } = await setup([ATB, ATB]);
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.groceries.id, amount: '90' });
    await h.photo();
    const first = await h.click('✅ Зберегти');
    expect(plain(first?.text ?? '')).toContain('⚠️ Бюджет «Продукти»: використано 83%');
    await h.photo('p2');
    const second = await h.click('✅ Зберегти все одно');
    expect(plain(second?.text ?? '')).toContain('🚨 Бюджет «Продукти» перевищено');
  });
});

describe('денний ліміт AI (фаза 6)', () => {
  it('ліміт вичерпано: фото й голос — пояснення; текст — правила з позначкою', async () => {
    const ai = createFakeAiProvider({ replies: [], transcripts: [] });
    const h = await createHarness({ ai });
    await h.link();
    await h.svc.households.setAiDailyLimit(h.hid, 0);
    expect((await h.photo())?.text).toContain('Денний ліміт витрат на AI');
    expect((await h.voice('v1'))?.text).toContain('Денний ліміт витрат на AI');
    const card = await h.say('вчора в атб лишив 430 на продукти');
    expect(card?.text).toContain('Денний ліміт AI вичерпано — розібрав за правилами');
    const simple = await h.say('кава 65');
    expect(simple?.text).not.toContain('ліміт');
    expect(ai.requests).toHaveLength(0);
    expect(h.mem.repo.receipts).toHaveLength(0);
  });

  it('витрати рахуються з llm_calls: перевищив — наступний AI-виклик не робимо', async () => {
    const ai = createFakeAiProvider({
      replies: [ATB],
      usage: { inputTokens: 600_000, outputTokens: 0 },
    });
    const h = await createHarness({ ai });
    await h.svc.categories.create({ householdId: h.hid, name: 'Побут' });
    await h.link();
    await h.svc.households.setAiDailyLimit(h.hid, 0.5);
    await h.photo();
    expect((await h.svc.households.aiUsage(h.hid)).spentUsd).toBeCloseTo(0.6);
    expect((await h.photo('p2'))?.text).toContain('Денний ліміт витрат на AI');
    expect(ai.requests).toHaveLength(1);
  });
});

describe('тихі години алертів (фаза 6)', () => {
  it('22:00–8:00 за часом household — push відкладено до 08:00, не втрачено', async () => {
    let now = '2026-11-24T21:30:00Z'; // 23:30 у Києві
    const { h } = await setup([], () => now);
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.cafe.id, amount: '100' });
    await h.svc.transactions.create({
      householdId: h.hid,
      accountId: h.mono.id,
      type: 'expense',
      amount: '95',
      categoryId: h.cafe.id,
    });
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 0 });
    expect(h.mem.jobs[0]).toMatchObject({
      status: 'pending',
      runAfter: '2026-11-25T06:00:00.000Z',
    });
    now = '2026-11-25T05:59:00Z';
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 0, sent: 0 });
    now = '2026-11-25T06:00:00Z'; // 08:00
    expect(await h.bot.notifier.drain()).toEqual({ jobs: 1, sent: 1 });
    expect(plain(h.tg.last(CHAT)?.text ?? '')).toContain('⚠️ Бюджет «Кафе й ресторани»');
  });
});

describe('стенограма фази 6', () => {
  it('чек → картка → правка категорії → дубль → збереження → /undo → ліміт', async () => {
    const { h } = await setup([
      ATB,
      receipt({
        merchant: 'Сільпо',
        total: '412.30',
        items: [
          { name: 'Банани', amount: '89.90', quantity: '1.236', category: 'Продукти' },
          { name: 'Сир твердий', amount: '182.40', category: 'Продукти', uncertain: true },
          { name: 'Серветки', amount: '40.00', category: 'Побут' },
        ],
      }),
      ATB,
    ]);
    await h.svc.budgets.set({ householdId: h.hid, categoryId: h.groceries.id, amount: '400' });
    await h.photo();
    await h.click('✏️ Категорії позицій');
    await h.click('3. Кава капучино · Кафе й ресторани');
    await h.click('🍽️ Їжа ›');
    await h.click('Продукти');
    await h.click('← Готово');
    await h.click('✅ Зберегти');
    await h.photo('p2', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7]));
    await h.click('💵 Сума');
    await h.say('312,30');
    await h.click('✅ Зберегти');
    await h.photo('p1');
    await h.click('❌ Скасувати');
    await h.say('/undo');
    await h.svc.households.setAiDailyLimit(h.hid, 0);
    h.note('— (owner поставив денний ліміт AI 0 $ у web → Налаштування) —');
    await h.photo('p3');
    const file = process.env.BOT_TRANSCRIPT_FILE_P6;
    if (file) writeFileSync(file, `${h.transcript.join('\n\n')}\n`);
  });
});
