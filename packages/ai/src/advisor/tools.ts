import {
  type AdvisorAction,
  type AnalyticsQuery,
  type CategoryTotal,
  type CurrencyCode,
  type FinanceServices,
  type Household,
  type LocalDate,
  type Money,
  type MoneyDelta,
  DomainError,
  ValidationError,
  addDays,
  advisorMonthName,
  buildCategoryTree,
  formatMoney,
  householdMonthByKey,
  householdMonthOf,
  isCurrencyCode,
  localDateOf,
  now,
  parseLocalDate,
  type InstantInput,
} from '@crab/core';
import type { ChatTool } from '../provider.js';

/**
 * Інструменти порадника (SPEC M10, фаза 9). Кожен — тонка обгортка над сервісами ядра, які
 * читають лише агрегати БД (`analytics_totals`, `budget_status`, …) під RLS користувача.
 * Модель не пише SQL і не бачить сирих рядків. Суми віддаємо вже відформатованими рядками, щоб
 * модель їх копіювала, а не рахувала (рішення фази 9: числа — лише з інструментів).
 */

export interface ToolResult {
  /** Період і фільтри, з яких узято числа (рішення фази 9, п. 7); null — довідка без періоду. */
  readonly scope: string | null;
  /** Короткі факти українською — для резервної відповіді без моделі. */
  readonly facts: readonly string[];
  readonly data: Readonly<Record<string, unknown>>;
  /** Дії, створені інструментом (чекають на підтвердження). */
  readonly actions?: readonly AdvisorAction[];
}

export interface ToolContext {
  readonly services: FinanceServices;
  readonly household: Household;
  readonly clock?: () => InstantInput;
}

const fm = (m: Money) => formatMoney(m, { locale: 'uk', fraction: 'auto' });
const pctFmt = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
const pct = (x: number) => `${pctFmt.format(x)}%`;

function delta(d: MoneyDelta): string {
  if (d.delta.amount === 0n) return `без змін (${fm(d.previous)})`;
  const sign = d.delta.amount > 0n ? '+' : '−';
  const abs = { ...d.delta, amount: d.delta.amount < 0n ? -d.delta.amount : d.delta.amount };
  return d.deltaPct === null
    ? `${sign}${fm(abs)} (було ${fm(d.previous)})`
    : `${sign}${pct(Math.abs(d.deltaPct))} (${sign}${fm(abs)}, було ${fm(d.previous)})`;
}

const dmy = (d: LocalDate) => d.split('-').reverse().join('.');

// ---------------------------------------------------------------- параметри
const FILTER_PROPS = {
  month: {
    type: 'string',
    description: 'Бюджетний місяць YYYY-MM. Не вказано — поточний.',
  },
  account: { type: 'string', description: 'Назва рахунку (з get_reference).' },
  category: {
    type: 'string',
    description: 'Назва категорії (разом з підкатегоріями).',
  },
  member: { type: 'string', description: 'Імʼя учасника — лише його записи.' },
  visibility: {
    type: 'string',
    enum: ['shared', 'personal'],
    description: 'Спільні або особисті.',
  },
  currency: {
    type: 'string',
    description: 'Валюта показу (UAH, USD, EUR, PLN). Не вказано — базова.',
  },
} as const;

function schema(
  props: Readonly<Record<string, unknown>>,
  required: readonly string[] = [],
): Readonly<Record<string, unknown>> {
  return { type: 'object', properties: props, required, additionalProperties: false };
}

export const ADVISOR_TOOLS: readonly ChatTool[] = [
  {
    name: 'get_reference',
    description:
      'Довідка household: рахунки, категорії (дерево), учасники, базова валюта, поточний місяць, доступні валюти. Викликай, щоб знати точні назви для фільтрів.',
    parameters: schema({}),
  },
  {
    name: 'get_spending',
    description:
      'Доходи, витрати, різниця за бюджетний місяць, розріз витрат за категоріями (з частками), порівняння з попереднім місяцем (MoM) і з тим самим місяцем торік (YoY).',
    parameters: schema(FILTER_PROPS),
  },
  {
    name: 'get_cashflow',
    description: 'Доходи, витрати й різниця по місяцях (до 12), що закінчуються вказаним місяцем.',
    parameters: schema({
      ...FILTER_PROPS,
      months: { type: 'integer', minimum: 2, maximum: 12, description: 'Скільки місяців (2–12).' },
    }),
  },
  {
    name: 'get_top_merchants',
    description: 'Топ продавців за витратами за місяць.',
    parameters: schema({
      ...FILTER_PROPS,
      limit: { type: 'integer', minimum: 1, maximum: 10 },
    }),
  },
  {
    name: 'explain_change',
    description:
      'Чому змінились витрати категорії: місяць проти попереднього і торішнього, підкатегорії, головні продавці обох місяців.',
    parameters: schema(
      {
        category: FILTER_PROPS.category,
        month: FILTER_PROPS.month,
        currency: FILTER_PROPS.currency,
      },
      ['category'],
    ),
  },
  {
    name: 'get_budget_status',
    description:
      'Бюджети місяця: ліміт, витрачено, залишок, відсоток, статус, заплановані регулярні платежі.',
    parameters: schema({ month: FILTER_PROPS.month }),
  },
  {
    name: 'get_goals_progress',
    description:
      'Цілі накопичень: зібрано, ціль, прогрес, статус, прогноз дати, скільки треба на місяць; середні заощадження.',
    parameters: schema({}),
  },
  {
    name: 'get_net_worth',
    description: 'Капітал: баланс кожного рахунку на кінець місяця (для поточного — на сьогодні).',
    parameters: schema({ month: FILTER_PROPS.month, currency: FILTER_PROPS.currency }),
  },
  {
    name: 'get_upcoming_payments',
    description: 'Регулярні платежі на найближчі N днів (за замовчуванням 30).',
    parameters: schema({ days: { type: 'integer', minimum: 1, maximum: 60 } }),
  },
  {
    name: 'propose_budget',
    description:
      'ЗАПРОПОНУВАТИ ліміт бюджету (нічого не змінює): створює картку, яку користувач має підтвердити. category — назва категорії витрат або не вказано для загального ліміту.',
    parameters: schema(
      {
        category: { type: 'string' },
        amount: { type: 'string', description: 'Сума в базовій валюті, напр. «6000».' },
        month: FILTER_PROPS.month,
      },
      ['amount'],
    ),
  },
  {
    name: 'propose_goal',
    description:
      'ЗАПРОПОНУВАТИ ціль накопичення (нічого не змінює): створює картку для підтвердження.',
    parameters: schema(
      {
        name: { type: 'string' },
        target: { type: 'string', description: 'Сума в базовій валюті.' },
        deadline: { type: 'string', description: 'YYYY-MM-DD, необовʼязково.' },
        priority: { type: 'integer', minimum: 1, maximum: 5 },
        shared: { type: 'boolean', description: 'Спільна (true) чи особиста.' },
      },
      ['name', 'target'],
    ),
  },
];

export const ADVISOR_TOOL_NAMES = new Set(ADVISOR_TOOLS.map((t) => t.name));

// ---------------------------------------------------------------- розбір аргументів
type Args = Readonly<Record<string, unknown>>;
const str = (a: Args, k: string): string | undefined => {
  const v = a[k];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
};
const int = (a: Args, k: string): number | undefined => {
  const v = a[k];
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined;
};

/** Помилка для моделі (не падіння): невідома категорія, неправильний місяць тощо. */
export class ToolInputError extends Error {}

const lc = (s: string) => s.toLocaleLowerCase('uk').trim();

async function findCategory(ctx: ToolContext, name: string, kind?: 'expense') {
  const all = (await ctx.services.categories.list(ctx.household.id)).filter(
    (c) => !c.archived && (kind === undefined || c.kind === kind),
  );
  const cat =
    all.find((c) => lc(c.name) === lc(name)) ?? all.find((c) => lc(c.name).includes(lc(name)));
  if (!cat) throw new ToolInputError(`Категорію «${name}» не знайдено. Викличте get_reference.`);
  return cat;
}

async function resolveQuery(
  ctx: ToolContext,
  a: Args,
): Promise<{ query: AnalyticsQuery; scope: string }> {
  const { services, household } = ctx;
  const hid = household.id;
  const startDay = household.settings.monthStartDay;
  const monthArg = str(a, 'month');
  let month;
  try {
    month = monthArg
      ? householdMonthByKey(monthArg, startDay)
      : householdMonthOf(localDateOf((ctx.clock ?? now)(), household.settings.timeZone), startDay);
  } catch {
    throw new ToolInputError(`Неправильний місяць «${monthArg ?? ''}» (потрібно YYYY-MM).`);
  }
  const filters: string[] = [];
  const query: AnalyticsQuery = { householdId: hid, monthKey: month.key };
  const account = str(a, 'account');
  if (account) {
    const all = await services.accounts.list(hid);
    const acc =
      all.find((x) => lc(x.name) === lc(account)) ??
      all.find((x) => lc(x.name).includes(lc(account)));
    if (!acc)
      throw new ToolInputError(
        `Рахунок «${account}» не знайдено. Є: ${all.map((x) => x.name).join(', ')}.`,
      );
    query.accountId = acc.id;
    filters.push(`рахунок «${acc.name}»`);
  }
  const category = str(a, 'category');
  if (category) {
    const cat = await findCategory(ctx, category);
    query.categoryId = cat.id;
    filters.push(`категорія «${cat.name}»`);
  }
  const member = str(a, 'member');
  if (member) {
    const all = await services.households.members(hid);
    const m =
      all.find((x) => lc(x.displayName) === lc(member)) ??
      all.find((x) => lc(x.displayName).includes(lc(member)));
    if (!m)
      throw new ToolInputError(
        `Учасника «${member}» не знайдено. Є: ${all.map((x) => x.displayName).join(', ')}.`,
      );
    query.userId = m.userId;
    filters.push(`учасник ${m.displayName}`);
  }
  const visibility = str(a, 'visibility');
  if (visibility === 'shared' || visibility === 'personal') {
    query.isShared = visibility === 'shared';
    filters.push(visibility === 'shared' ? 'лише спільні' : 'лише особисті');
  }
  const currency = str(a, 'currency')?.toUpperCase();
  if (currency && currency !== household.settings.baseCurrency) {
    if (!isCurrencyCode(currency)) throw new ToolInputError(`Невідома валюта ${currency}.`);
    query.currency = currency;
  }
  const scope = scopeText(
    month.key,
    month.start,
    month.end,
    filters,
    query.currency ?? household.settings.baseCurrency,
  );
  return { query, scope };
}

export function scopeText(
  monthKey: string,
  start: LocalDate,
  endExclusive: LocalDate,
  filters: readonly string[],
  currency: CurrencyCode,
): string {
  return `Період: ${advisorMonthName(monthKey)} (${dmy(start)}–${dmy(addDays(endExclusive, -1))}); фільтри: ${
    filters.length > 0 ? filters.join(', ') : 'немає'
  }; валюта: ${currency}`;
}

function categoryLines(list: readonly CategoryTotal[]): { lines: string[]; data: unknown[] } {
  const lines: string[] = [];
  const data: unknown[] = [];
  for (const c of list.slice(0, 8)) {
    const name = c.name ?? 'Без категорії';
    lines.push(`${name}: ${fm(c.total)} (${pct(c.share * 100)})`);
    data.push({
      category: name,
      total: fm(c.total),
      share: pct(c.share * 100),
      count: c.count,
      children: c.children.slice(0, 5).map((ch) => ({
        category: ch.name ?? 'Без категорії',
        total: fm(ch.total),
        share: pct(ch.share * 100),
      })),
    });
  }
  return { lines, data };
}

// ---------------------------------------------------------------- виконання
export async function runTool(ctx: ToolContext, name: string, args: Args): Promise<ToolResult> {
  if (!ADVISOR_TOOL_NAMES.has(name)) throw new ToolInputError(`Невідомий інструмент ${name}.`);
  const { services, household } = ctx;
  // household завжди з контексту (JWT / RLS), ніколи з аргументів моделі
  const hid = household.id;
  switch (name) {
    case 'get_reference': {
      const [accounts, categories, members, currencies] = await Promise.all([
        services.accounts.list(hid),
        services.categories.list(hid),
        services.households.members(hid),
        services.analytics.currencies(hid),
      ]);
      const tree = buildCategoryTree(categories);
      const current = householdMonthOf(
        localDateOf((ctx.clock ?? now)(), household.settings.timeZone),
        household.settings.monthStartDay,
      );
      return {
        scope: null,
        facts: [],
        data: {
          household: household.name,
          baseCurrency: household.settings.baseCurrency,
          currentMonth: current.key,
          currencies,
          accounts: accounts
            .filter((x) => !x.archived)
            .map((x) => ({ name: x.name, currency: x.currency })),
          categories: tree.map((c) => ({
            name: c.name,
            kind: c.kind,
            children: c.children.map((ch) => ch.name),
          })),
          members: members.map((m) => m.displayName),
        },
      };
    }
    case 'get_spending': {
      const { query, scope } = await resolveQuery(ctx, args);
      const d = await services.analytics.dashboard(query);
      const cats = categoryLines(d.summary.expenseByCategory);
      const facts = [
        `Доходи: ${fm(d.summary.income)}`,
        `Витрати: ${fm(d.summary.expense)}`,
        `Різниця: ${fm(d.summary.net)}`,
        `Витрати до попереднього місяця: ${delta(d.vsPrevious.expense)}`,
        ...cats.lines.slice(0, 3).map((l) => `• ${l}`),
      ];
      return {
        scope,
        facts,
        data: {
          income: fm(d.summary.income),
          expense: fm(d.summary.expense),
          net: fm(d.summary.net),
          transactions: d.summary.transactionCount,
          expenseByCategory: cats.data,
          vsPreviousMonth: {
            month: advisorMonthName(d.previousMonth.key),
            income: delta(d.vsPrevious.income),
            expense: delta(d.vsPrevious.expense),
          },
          vsYearAgo: {
            month: advisorMonthName(d.yearAgoMonth.key),
            income: delta(d.vsYearAgo.income),
            expense: delta(d.vsYearAgo.expense),
          },
          missingRates: d.missingRates,
          ...(d.summary.transactionCount === 0 ? { note: 'немає даних за цей період' } : {}),
        },
      };
    }
    case 'get_cashflow': {
      const { query, scope } = await resolveQuery(ctx, args);
      const d = await services.analytics.dashboard(query);
      const n = Math.min(12, Math.max(2, int(args, 'months') ?? 6));
      const points = d.cashflow.slice(-n).map((p) => ({
        month: advisorMonthName(p.monthKey),
        income: fm(p.income),
        expense: fm(p.expense),
        net: fm(p.net),
      }));
      const first = points[0];
      return {
        scope: scope.replace(
          /^Період: [^;]+/,
          `Період: ${first?.month ?? ''} – ${advisorMonthName(d.month.key)}`,
        ),
        facts: points.map(
          (p) => `${p.month}: доходи ${p.income}, витрати ${p.expense}, різниця ${p.net}`,
        ),
        data: { months: points },
      };
    }
    case 'get_top_merchants': {
      const { query, scope } = await resolveQuery(ctx, args);
      const d = await services.analytics.dashboard(query);
      const limit = Math.min(10, Math.max(1, int(args, 'limit') ?? 5));
      const list = d.merchants
        .slice(0, limit)
        .map((m) => ({ merchant: m.merchant, total: fm(m.total), count: m.count }));
      return {
        scope,
        facts: list.map((m) => `${m.merchant}: ${m.total} (${String(m.count)} разів)`),
        data: { merchants: list, ...(list.length === 0 ? { note: 'немає даних' } : {}) },
      };
    }
    case 'explain_change': {
      const { query, scope } = await resolveQuery(ctx, args);
      const d = await services.analytics.dashboard(query);
      const prev = await services.analytics.dashboard({ ...query, monthKey: d.previousMonth.key });
      const facts = [
        `Цей місяць: ${fm(d.summary.expense)}`,
        `До попереднього місяця: ${delta(d.vsPrevious.expense)}`,
        `До того ж місяця торік: ${delta(d.vsYearAgo.expense)}`,
      ];
      return {
        scope,
        facts,
        data: {
          expense: fm(d.summary.expense),
          vsPreviousMonth: {
            month: advisorMonthName(d.previousMonth.key),
            change: delta(d.vsPrevious.expense),
          },
          vsYearAgo: {
            month: advisorMonthName(d.yearAgoMonth.key),
            change: delta(d.vsYearAgo.expense),
          },
          subcategories: d.summary.expenseByCategory.flatMap((x) =>
            x.children.map((ch) => ({ category: ch.name ?? 'Без категорії', total: fm(ch.total) })),
          ),
          topMerchantsThisMonth: d.merchants
            .slice(0, 5)
            .map((m) => ({ merchant: m.merchant, total: fm(m.total), count: m.count })),
          topMerchantsPreviousMonth: prev.merchants
            .slice(0, 5)
            .map((m) => ({ merchant: m.merchant, total: fm(m.total), count: m.count })),
        },
      };
    }
    case 'get_budget_status': {
      const { scope } = await resolveQuery(ctx, { month: args.month });
      const monthKey = /\d{4}-\d{2}/.exec(str(args, 'month') ?? '')?.[0];
      const o = await services.budgets.overview({
        householdId: hid,
        ...(monthKey ? { monthKey } : {}),
      });
      const lines = [...(o.total ? [o.total] : []), ...o.categories].map((l) => ({
        budget: l.category ? l.category.name : 'Загальний',
        limit: fm(l.limit),
        spent: fm(l.spent),
        remaining: fm(l.remaining),
        used: pct(l.usedPct),
        status: { ok: 'в межах', warning: 'наближається до ліміту', exceeded: 'перевищено' }[
          l.status
        ],
        committed: fm(l.committed),
      }));
      return {
        scope,
        facts: lines.map((l) => `${l.budget}: ${l.spent} з ${l.limit} (${l.used}), ${l.status}`),
        data: { budgets: lines, ...(lines.length === 0 ? { note: 'бюджетів не задано' } : {}) },
      };
    }
    case 'get_goals_progress': {
      const o = await services.goals.overview(hid);
      const status = {
        achieved: 'зібрано',
        on_track: 'встигаємо',
        behind: 'не встигаємо',
        overdue: 'дедлайн минув',
        no_savings: 'немає заощаджень для прогнозу',
      } as const;
      const goals = o.goals.map((g) => ({
        name: g.goal.name,
        saved: fm(g.goal.saved),
        target: fm(g.goal.target),
        progress: pct(Math.floor(g.progress * 1000) / 10),
        remaining: fm(g.remaining),
        status: status[g.status],
        deadline: g.goal.deadline ? dmy(g.goal.deadline) : null,
        forecast: g.forecastDate ? advisorMonthName(g.forecastDate.slice(0, 7)) : null,
        requiredMonthly: g.requiredMonthly ? fm(g.requiredMonthly) : null,
        shared: g.goal.isShared,
      }));
      return {
        scope: `Цілі станом на ${dmy(o.today)}; середні заощадження — за ${String(o.savings.months.length)} останні повні місяці`,
        facts: goals.map((g) => `${g.name}: ${g.saved} з ${g.target} (${g.progress}), ${g.status}`),
        data: {
          averageMonthlySavings: o.savings.monthly ? fm(o.savings.monthly) : null,
          goals,
          ...(goals.length === 0 ? { note: 'цілей немає' } : {}),
        },
      };
    }
    case 'get_net_worth': {
      const { query, scope } = await resolveQuery(ctx, {
        month: args.month,
        currency: args.currency,
      });
      const d = await services.analytics.dashboard(query);
      const last = d.netWorth.at(-1);
      const accounts = (last?.accounts ?? []).map((x) => ({
        account: x.name,
        value: x.value ? fm(x.value) : 'немає курсу',
      }));
      return {
        scope: `${scope}; станом на ${last ? dmy(last.date) : '—'}`,
        facts: [
          `Капітал: ${last ? fm(last.total) : 'немає даних'}`,
          ...accounts.map((x) => `${x.account}: ${x.value}`),
        ],
        data: {
          total: last ? fm(last.total) : null,
          accounts,
          byMonth: d.netWorth.map((p) => ({
            month: advisorMonthName(p.monthKey),
            total: fm(p.total),
          })),
        },
      };
    }
    case 'get_upcoming_payments': {
      const days = Math.min(60, Math.max(1, int(args, 'days') ?? 30));
      const today = localDateOf((ctx.clock ?? now)(), household.settings.timeZone);
      const list = await services.recurring.upcoming({ householdId: hid, days });
      const items = list.map((u) => ({
        name: u.payment.name,
        date: dmy(u.dueDate),
        amount: fm(u.amount),
      }));
      return {
        scope: `Період: ${dmy(today)}–${dmy(addDays(today, days - 1))} (${String(days)} днів); фільтри: немає`,
        facts: items.map((i) => `${i.date}: ${i.name} — ${i.amount}`),
        data: { payments: items, ...(items.length === 0 ? { note: 'платежів немає' } : {}) },
      };
    }
    case 'propose_budget': {
      const amount = str(args, 'amount');
      if (!amount) throw new ToolInputError('Потрібна сума.');
      const monthKey = str(args, 'month');
      const category = str(args, 'category');
      const action = await services.advisor.proposeBudget({
        householdId: hid,
        category: category ? (await findCategory(ctx, category, 'expense')).id : null,
        amount,
        ...(monthKey ? { monthKey } : {}),
      });
      // Період і фільтри дії — як у відповідях-аналітиці (SPEC §13 п. 62): місяць ліміту й категорія.
      const { scope } = await resolveQuery(ctx, {
        ...(monthKey ? { month: monthKey } : {}),
        ...(category ? { category } : {}),
      });
      return {
        scope: scope.replace(/; валюта: [A-Z]{3}$/, ''),
        facts: [`Пропозиція: ${action.summary} — чекає підтвердження`],
        data: {
          proposal: action.summary,
          status: 'чекає підтвердження користувача (кнопка «Підтвердити»)',
        },
        actions: [action],
      };
    }
    case 'propose_goal': {
      const goalName = str(args, 'name');
      const target = str(args, 'target');
      if (!goalName || !target) throw new ToolInputError('Потрібні назва і сума цілі.');
      const deadline = str(args, 'deadline');
      const priority = int(args, 'priority');
      const shared = args.shared;
      const action = await services.advisor.proposeGoal({
        householdId: hid,
        name: goalName,
        target,
        ...(deadline ? { deadline } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(typeof shared === 'boolean' ? { isShared: shared } : {}),
      });
      const today = localDateOf((ctx.clock ?? now)(), household.settings.timeZone);
      return {
        scope: `Період: з ${dmy(today)} ${deadline ? `до ${dmy(parseLocalDate(deadline))}` : 'без дедлайну'}; фільтри: немає`,
        facts: [`Пропозиція: ${action.summary} — чекає підтвердження`],
        data: {
          proposal: action.summary,
          status: 'чекає підтвердження користувача (кнопка «Підтвердити»)',
        },
        actions: [action],
      };
    }
    default:
      throw new ToolInputError(`Невідомий інструмент ${name}.`);
  }
}

/** Помилка інструмента → текст для моделі (без стеку й внутрішніх деталей). */
export function toolErrorText(error: unknown): string {
  if (error instanceof ToolInputError) return error.message;
  if (error instanceof ValidationError)
    return `Неправильне значення поля ${error.field} (${error.reason}).`;
  if (error instanceof DomainError) return `Помилка: ${error.message}`;
  return 'Інструмент тимчасово недоступний.';
}
