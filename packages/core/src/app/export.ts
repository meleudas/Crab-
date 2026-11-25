import { currencyInfo } from '../money/currency.js';
import type { Money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import type { LocalDate } from '../time/local-date.js';
import { toCsv } from '../export/csv.js';
import { type ExportCell, type ExportTable, date, num, text } from '../export/table.js';
import { XLSX_MIME, toXlsx } from '../export/xlsx.js';
import { memberName } from './analytics.js';
import { categoryWithDescendants } from './categories.js';
import type { Category, TransactionSource } from './model.js';
import type { FinanceRepository, TransactionFilter } from './ports.js';
import { type PeriodQuery, loadHousehold, resolvePeriod } from './shared.js';
import { summarizePeriod } from './summary.js';

export type ExportLocale = 'uk' | 'en';
export type ExportFormat = 'csv' | 'xlsx';

/** Експорт обраного періоду (рішення фази 8: лише період, з фільтрами аналітики). */
export interface ExportQuery extends PeriodQuery {
  householdId: string;
  accountId?: string;
  categoryId?: string;
  userId?: string;
  isShared?: boolean;
}

export interface ExportFile {
  readonly filename: string;
  readonly mimeType: string;
  readonly data: Uint8Array;
  readonly rows: number;
}

const LABELS = {
  uk: {
    operations: 'Операції',
    summary: 'Підсумок',
    columns: [
      'Дата',
      'Тип',
      'Сума',
      'Валюта',
      'Сума в базовій валюті',
      'Базова валюта',
      'Рахунок',
      'На рахунок',
      'Сума зарахування',
      'Категорія',
      'Продавець',
      'Нотатка',
      'Автор',
      'Видимість',
      'Джерело',
    ],
    types: { expense: 'Витрата', income: 'Дохід', transfer: 'Переказ' },
    shared: 'спільна',
    personal: 'особиста',
    noCategory: 'Без категорії',
    period: 'Період',
    income: 'Доходи',
    expense: 'Витрати',
    net: 'Різниця',
    category: 'Категорія витрат',
    amount: 'Сума',
    share: 'Частка, %',
    count: 'Записів',
    sources: {
      manual: 'web',
      telegram: 'Telegram',
      telegram_voice: 'Telegram (голос)',
      receipt: 'чек',
      recurring: 'регулярний платіж',
      import: 'імпорт',
    } as Record<string, string>,
  },
  en: {
    operations: 'Transactions',
    summary: 'Summary',
    columns: [
      'Date',
      'Type',
      'Amount',
      'Currency',
      'Base amount',
      'Base currency',
      'Account',
      'To account',
      'Received amount',
      'Category',
      'Merchant',
      'Note',
      'Author',
      'Visibility',
      'Source',
    ],
    types: { expense: 'Expense', income: 'Income', transfer: 'Transfer' },
    shared: 'shared',
    personal: 'personal',
    noCategory: 'No category',
    period: 'Period',
    income: 'Income',
    expense: 'Expenses',
    net: 'Net',
    category: 'Expense category',
    amount: 'Amount',
    share: 'Share, %',
    count: 'Entries',
    sources: {
      manual: 'web',
      telegram: 'Telegram',
      telegram_voice: 'Telegram (voice)',
      receipt: 'receipt',
      recurring: 'recurring payment',
      import: 'import',
    } as Record<string, string>,
  },
} as const;

const WIDTHS = [12, 10, 12, 8, 14, 10, 18, 18, 14, 26, 22, 30, 14, 11, 16];

/** Точний десятковий рядок суми (без float): -125050 UAH → «-1250.50». */
export function moneyDecimal(value: Money, sign: 1 | -1 = 1): string {
  const units = currencyInfo(value.currency).minorUnits;
  const minor = value.amount * BigInt(sign);
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor).toString().padStart(units + 1, '0');
  const whole = digits.slice(0, digits.length - units);
  const frac = units > 0 ? `.${digits.slice(-units)}` : '';
  return `${negative ? '-' : ''}${whole}${frac}`;
}

function slug(name: string): string {
  const s = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'household';
}

function categoryPath(categories: readonly Category[], id: string | null): string | null {
  if (id === null) return null;
  const c = categories.find((x) => x.id === id);
  if (!c) return null;
  const parent = c.parentId ? categories.find((x) => x.id === c.parentId) : undefined;
  return parent ? `${parent.name} › ${c.name}` : c.name;
}

interface ExportRow {
  date: LocalDate;
  at: string;
  cells: ExportCell[];
}

export function createExportService(repo: FinanceRepository, clock: () => InstantInput = now) {
  async function tables(
    query: ExportQuery,
    locale: ExportLocale,
  ): Promise<{
    from: LocalDate;
    to: LocalDate;
    name: string;
    tables: ExportTable[];
    rows: number;
  }> {
    const L = LABELS[locale];
    const household = await loadHousehold(repo, query.householdId);
    const period = resolvePeriod(household, query, clock());
    const [categories, accounts, members] = await Promise.all([
      repo.listCategories(household.id),
      repo.listAccounts(household.id),
      repo.listMembers(household.id),
    ]);
    const categoryIds = query.categoryId
      ? categoryWithDescendants(categories, query.categoryId)
      : undefined;
    const filter: TransactionFilter = {
      householdId: household.id,
      from: period.from,
      to: period.to,
      limit: 50_000,
      ...(query.accountId ? { accountId: query.accountId } : {}),
      ...(categoryIds ? { categoryIds } : {}),
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.isShared !== undefined ? { isShared: query.isShared } : {}),
    };
    // Перекази не мають категорії й завжди спільні: з фільтром категорії чи «особисті» їх немає.
    const withTransfers = !categoryIds && query.isShared !== false;
    const [transactions, allTransfers, totals] = await Promise.all([
      repo.listTransactions(filter),
      withTransfers
        ? repo.listTransfers({
            householdId: household.id,
            from: period.from,
            to: period.to,
            ...(query.accountId ? { accountId: query.accountId } : {}),
          })
        : Promise.resolve([]),
      repo.analyticsTotals({
        householdId: household.id,
        from: period.from,
        to: period.to,
        bucket: 'period',
        ...(query.accountId ? { accountId: query.accountId } : {}),
        ...(categoryIds ? { categoryIds } : {}),
        ...(query.userId ? { userId: query.userId } : {}),
        ...(query.isShared !== undefined ? { isShared: query.isShared } : {}),
      }),
    ]);
    // фільтр «учасник» — і для переказів (автор переказу)
    const transfers = query.userId
      ? allTransfers.filter((t) => t.userId === query.userId)
      : allTransfers;
    const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? '';
    const base = household.settings.baseCurrency;
    const source = (s: TransactionSource) => L.sources[s] ?? s;

    const rows: ExportRow[] = [
      ...transactions.map((t) => {
        const sign = t.type === 'expense' ? -1 : 1;
        return {
          date: t.localDate,
          at: t.occurredAt,
          cells: [
            date(t.localDate),
            text(L.types[t.type]),
            num(moneyDecimal(t.amount, sign), true),
            text(t.amount.currency),
            num(moneyDecimal(t.baseAmount, sign), true),
            text(base),
            text(accountName(t.accountId)),
            null,
            null,
            text(categoryPath(categories, t.categoryId) ?? L.noCategory),
            text(t.merchant),
            text(t.note),
            text(memberName(members, t.userId)),
            text(t.isShared ? L.shared : L.personal),
            text(source(t.source)),
          ],
        };
      }),
      ...(query.userId ? transfers.filter((t) => t.userId === query.userId) : transfers).map(
        (t) => ({
          date: t.localDate,
          at: t.occurredAt,
          cells: [
            date(t.localDate),
            text(L.types.transfer),
            num(moneyDecimal(t.fromAmount, -1), true),
            text(t.fromAmount.currency),
            null,
            null,
            text(accountName(t.fromAccountId)),
            text(accountName(t.toAccountId)),
            num(moneyDecimal(t.toAmount), true),
            null,
            null,
            text(t.note),
            text(memberName(members, t.userId)),
            text(L.shared),
            text(source(t.source)),
          ],
        }),
      ),
    ].sort((a, b) => (a.date === b.date ? a.at.localeCompare(b.at) : a.date.localeCompare(b.date)));

    const operations: ExportTable = {
      name: L.operations,
      columns: L.columns.map((header, i) => ({ header, width: WIDTHS[i] ?? 14 })),
      rows: rows.map((r) => r.cells),
    };

    const summary = summarizePeriod(
      totals.map((r) => ({
        type: r.type,
        categoryId: r.categoryId,
        totalMinor: r.totalMinor,
        count: r.count,
      })),
      categories,
      base,
    );
    const pct = (share: number) => (Math.round(share * 1000) / 10).toFixed(1);
    const summaryRows: ExportCell[][] = [
      [text(L.period), text(`${period.from} — ${period.to}`), null, null],
      [text(L.income), num(moneyDecimal(summary.income), true), null, null],
      [text(L.expense), num(moneyDecimal(summary.expense), true), null, null],
      [text(L.net), num(moneyDecimal(summary.net), true), null, null],
      [null, null, null, null],
      [text(L.category), text(`${L.amount}, ${base}`), text(L.share), text(L.count)],
    ];
    for (const c of summary.expenseByCategory) {
      summaryRows.push([
        text(c.name ?? L.noCategory),
        num(moneyDecimal(c.total), true),
        num(pct(c.share)),
        num(String(c.count)),
      ]);
      for (const child of c.children)
        summaryRows.push([
          text(`   ${child.name ?? ''}`),
          num(moneyDecimal(child.total), true),
          num(pct(child.share)),
          num(String(child.count)),
        ]);
    }
    const summaryTable: ExportTable = {
      name: L.summary,
      columns: [
        { header: household.name, width: 30 },
        { header: base, width: 16 },
        { header: '', width: 10 },
        { header: '', width: 10 },
      ],
      rows: summaryRows,
    };
    return {
      from: period.from,
      to: period.to,
      name: `crab-${slug(household.name)}-${period.month?.key ?? `${period.from}_${period.to}`}`,
      tables: [operations, summaryTable],
      rows: rows.length,
    };
  }

  return {
    /** Таблиці експорту (для попереднього перегляду і тестів). */
    tables,

    async file(
      query: ExportQuery,
      format: ExportFormat,
      locale: ExportLocale,
    ): Promise<ExportFile> {
      const t = await tables(query, locale);
      const [operations] = t.tables;
      if (format === 'csv') {
        if (!operations) throw new Error('no operations table');
        return {
          filename: `${t.name}.csv`,
          mimeType: 'text/csv;charset=utf-8',
          data: new TextEncoder().encode(toCsv(operations, { locale })),
          rows: t.rows,
        };
      }
      return {
        filename: `${t.name}.xlsx`,
        mimeType: XLSX_MIME,
        data: toXlsx(t.tables),
        rows: t.rows,
      };
    },
  };
}

export type ExportService = ReturnType<typeof createExportService>;
