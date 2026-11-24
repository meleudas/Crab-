import { describe, expect, it } from 'vitest';
import { toCsv } from '../export/csv.js';
import { crc32, unzipStore, zipStore } from '../export/zip.js';
import { toXlsx } from '../export/xlsx.js';
import { money } from '../money/money.js';
import { moneyDecimal } from './export.js';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';

const NOW = '2026-11-24T08:00:00Z';

async function setup() {
  const clock = () => NOW;
  const repo = createMemoryRepository({ fxRates: { 'USD/UAH': '40' }, clock });
  const svc = createFinanceServices(repo, clock);
  const hid = await svc.households.create({ name: 'Сімʼя Лісових', displayName: 'Макс' });
  const card = await svc.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
    openingBalance: '10 000',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
    openingBalance: '100',
  });
  const food = await svc.categories.create({ householdId: hid, name: 'Їжа' });
  const groceries = await svc.categories.create({
    householdId: hid,
    name: 'Продукти',
    parentId: food.id,
  });
  const cafe = await svc.categories.create({ householdId: hid, name: 'Кафе' });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
  });
  const tx = (
    type: 'expense' | 'income',
    amount: string,
    localDate: string,
    categoryId: string | null,
    merchant: string | null = null,
    extra: { isShared?: boolean; note?: string } = {},
  ) =>
    svc.transactions.create({
      householdId: hid,
      accountId: card.id,
      type,
      amount,
      localDate,
      categoryId,
      merchant,
      ...extra,
    });
  // рік тому, жовтень, листопад
  await tx('expense', '800', '2025-11-10', groceries.id, 'Сільпо');
  await tx('income', '30000', '2026-10-05', salary.id);
  await tx('expense', '1000', '2026-10-03', groceries.id, 'Сільпо');
  await tx('expense', '500', '2026-10-20', cafe.id);
  await tx('income', '32000', '2026-11-05', salary.id);
  await tx('expense', '1200', '2026-11-02', groceries.id, 'Сільпо');
  await tx('expense', '300', '2026-11-03', food.id, ' сільпо ');
  await tx('expense', '600', '2026-11-20', cafe.id, 'Пузата Хата', {
    isShared: false,
    note: '=SUM(A1)',
  });
  await svc.transfers.create({
    householdId: hid,
    fromAccountId: card.id,
    toAccountId: usd.id,
    amount: '4000',
    receivedAmount: '100',
    localDate: '2026-11-10',
  });
  return { repo, svc, hid, card, usd, food, groceries, cafe };
}

describe('фаза 8: аналітика', () => {
  it('дашборд: підсумок, MoM і YoY, cashflow 12 міс., по днях, продавці, net worth', async () => {
    const { svc, hid, food } = await setup();
    const d = await svc.analytics.dashboard({ householdId: hid, monthKey: '2026-11' });
    expect(d.currency).toBe('UAH');
    expect([d.month.key, d.previousMonth.key, d.yearAgoMonth.key]).toEqual([
      '2026-11',
      '2026-10',
      '2025-11',
    ]);
    expect(d.summary.expense.amount).toBe(210_000n);
    expect(d.summary.income.amount).toBe(3_200_000n);
    expect(d.summary.expenseByCategory[0]?.categoryId).toBe(food.id);
    expect(d.summary.expenseByCategory[0]?.total.amount).toBe(150_000n);
    expect(d.vsPrevious.expense.delta.amount).toBe(60_000n);
    expect(d.vsPrevious.expense.deltaPct).toBe(40);
    expect(d.vsYearAgo.expense.previous.amount).toBe(80_000n);
    expect(d.vsYearAgo.expense.deltaPct).toBe(162.5);

    expect(d.cashflow).toHaveLength(12);
    expect(d.cashflow[0]?.monthKey).toBe('2025-12');
    expect(d.cashflow.at(-1)).toMatchObject({ monthKey: '2026-11' });
    expect(d.cashflow.at(-2)?.net.amount).toBe(3_000_000n - 150_000n);

    expect(d.daily).toHaveLength(30);
    expect(d.daily[1]?.cumulative?.amount).toBe(120_000n);
    expect(d.daily[2]?.cumulative?.amount).toBe(150_000n);
    expect(d.daily[23]?.cumulative?.amount).toBe(210_000n); // 24.11 — сьогодні
    expect(d.daily[24]?.cumulative).toBeNull(); // майбутнє
    expect(d.daily[2]?.previousCumulative?.amount).toBe(100_000n);
    expect(d.daily[29]?.previousCumulative?.amount).toBe(150_000n);

    expect(d.merchants.map((m) => [m.merchant, m.total.amount, m.count])).toEqual([
      ['сільпо', 150_000n, 2],
      ['Пузата Хата', 60_000n, 1],
    ]);

    expect(d.netWorth).toHaveLength(12);
    const last = d.netWorth.at(-1);
    expect(last?.date).toBe('2026-11-24');
    // картка: 10 000 − 800 + 30 000 − 1 500 + 32 000 − 2 100 − 4 000 = 63 600; долари: 100 + 100 = 200 $ = 8 000 грн
    expect(last?.accounts.map((a) => a.value?.amount)).toEqual([6_360_000n, 800_000n]);
    expect(last?.total.amount).toBe(7_160_000n);
    expect(d.netWorth.find((p) => p.monthKey === '2026-10')?.total.amount).toBe(
      1_000_000n - 80_000n + 2_850_000n + 400_000n,
    );
    expect(d.currencies).toEqual(['UAH', 'USD']);
  });

  it('перемикач валют: суми за курсом НБУ; без курсу — не вигадуємо', async () => {
    const { svc, hid } = await setup();
    const usd = await svc.analytics.dashboard({
      householdId: hid,
      monthKey: '2026-11',
      currency: 'USD',
    });
    expect(usd.summary.expense).toEqual(money(5_250n, 'USD'));
    expect(usd.netWorth.at(-1)?.total.amount).toBe(179_000n); // 63 600 / 40 + 200
    expect(usd.missingRates).toBe(0);
    const eur = await svc.analytics.dashboard({
      householdId: hid,
      monthKey: '2026-11',
      currency: 'EUR',
    });
    expect(eur.summary.expense.amount).toBe(0n);
    expect(eur.missingRates).toBe(8);
    expect(eur.netWorth.at(-1)?.missing).toBe(2);
    expect(eur.currencies).toContain('EUR');
  });

  it('фільтри: категорія з підкатегоріями, видимість, учасник, рахунок', async () => {
    const { svc, hid, food, usd } = await setup();
    const q = { householdId: hid, monthKey: '2026-11' };
    const byFood = await svc.analytics.dashboard({ ...q, categoryId: food.id });
    expect(byFood.summary.expense.amount).toBe(150_000n);
    expect(byFood.summary.income.amount).toBe(0n);
    const personal = await svc.analytics.dashboard({ ...q, isShared: false });
    expect(personal.summary.expense.amount).toBe(60_000n);
    const other = await svc.analytics.dashboard({ ...q, userId: 'someone-else' });
    expect(other.summary.transactionCount).toBe(0);
    const onUsd = await svc.analytics.dashboard({ ...q, accountId: usd.id });
    expect(onUsd.summary.transactionCount).toBe(0);
    // експорт з фільтром учасника не підмішує чужі перекази
    const mine = await svc.exports.file({ ...q, userId: 'user-1' }, 'csv', 'en');
    expect(mine.rows).toBe(5);
    const nobody = await svc.exports.file({ ...q, userId: 'someone-else' }, 'csv', 'en');
    expect(nobody.rows).toBe(0);
  });

  it('експорт CSV: обраний період, BOM, «;» і кома для uk, перекази, захист від формул', async () => {
    const { svc, hid } = await setup();
    const file = await svc.exports.file({ householdId: hid, monthKey: '2026-11' }, 'csv', 'uk');
    expect(file.filename).toBe('crab-сімʼя-лісових-2026-11.csv');
    expect(file.rows).toBe(5);
    const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(file.data);
    expect(csv.startsWith('\uFEFFДата;Тип;Сума;Валюта;')).toBe(true);
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(6);
    expect(lines[1]).toBe(
      '02.11.2026;Витрата;-1200,00;UAH;-1200,00;UAH;Картка;;;Їжа › Продукти;Сільпо;;Макс;спільна;web',
    );
    expect(lines[4]).toContain(
      '10.11.2026;Переказ;-4000,00;UAH;;;Картка;Долари;100,00;;;;Макс;спільна;web',
    );
    expect(lines[5]).toContain(`;"'=SUM(A1)";Макс;особиста;web`);
    expect(csv).not.toContain('2025-11');
    const en = await svc.exports.file({ householdId: hid, monthKey: '2026-11' }, 'csv', 'en');
    expect(new TextDecoder().decode(en.data).split('\r\n')[1]).toBe(
      '2026-11-02,Expense,-1200.00,UAH,-1200.00,UAH,Картка,,,Їжа › Продукти,Сільпо,,Макс,shared,web',
    );
  });

  it('експорт XLSX: два аркуші, числа — числами, дати — датами; фільтр категорії без переказів', async () => {
    const { svc, hid, food } = await setup();
    const file = await svc.exports.file(
      { householdId: hid, monthKey: '2026-11', categoryId: food.id },
      'xlsx',
      'uk',
    );
    expect(file.filename.endsWith('.xlsx')).toBe(true);
    expect(file.rows).toBe(2);
    const parts = unzipStore(file.data);
    expect([...parts.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    const dec = (n: string) => new TextDecoder().decode(parts.get(n));
    expect(dec('xl/workbook.xml')).toContain('<sheet name="Операції" sheetId="1" r:id="rId1"/>');
    const sheet = dec('xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<c r="A2" s="3"><v>46328</v></c>'); // 02.11.2026
    expect(sheet).toContain('<c r="C2" s="2"><v>-1200.00</v></c>');
    expect(sheet).not.toContain('Переказ');
    expect(sheet).toContain('<autoFilter ref="A1:O3"/>');
    const summary = dec('xl/worksheets/sheet2.xml');
    expect(summary).toContain('Витрати');
    expect(summary).toContain('<v>-1500.00</v>'.replace('-', ''));
  });

  it('zip/crc32 і точні десяткові суми', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    const z = zipStore([{ name: 'a.txt', data: new TextEncoder().encode('привіт') }]);
    expect(new TextDecoder().decode(unzipStore(z).get('a.txt'))).toBe('привіт');
    expect(moneyDecimal(money(-125_050n, 'UAH'))).toBe('-1250.50');
    expect(moneyDecimal(money(5n, 'USD'), -1)).toBe('-0.05');
    expect(
      toCsv(
        { name: 'x', columns: [{ header: 'a;b', width: 1 }], rows: [[{ t: 's', v: 'x"y' }]] },
        { locale: 'uk' },
      ),
    ).toBe('\uFEFF"a;b"\r\n"x""y"\r\n');
    expect(toXlsx([{ name: 'a/b', columns: [], rows: [] }]).byteLength).toBeGreaterThan(500);
  });
});
