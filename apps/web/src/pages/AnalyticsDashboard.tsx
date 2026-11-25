import { type CategoryDelta, type Dashboard, type MoneyDelta } from '@crab/core';
import type { ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { DeltaBadge } from '../components/DeltaBadge';
import { type Locale, useI18n } from '../i18n';
import { colorAt, fmtAxis, fmtMajor, toMajor } from '../lib/chart';
import { fmtDate, fmtMoney, fmtMonthKey } from '../lib/format';

const CHART_H = 260;

function shortMonth(key: string, locale: Locale): string {
  const [y = '1970', m = '1'] = key.split('-');
  return new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(Number(y), Number(m) - 1, 15)));
}

function ChartCard({
  title,
  hint,
  children,
  table,
  testId,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  table: ReactNode;
  testId: string;
}) {
  const { t } = useI18n();
  return (
    <section className="card chart-card" data-testid={testId}>
      <h2>{title}</h2>
      {hint ? <p className="muted small chart-hint">{hint}</p> : null}
      <div className="chart-box">{children}</div>
      <details className="chart-data">
        <summary className="small muted">{t('analytics.dataTable')}</summary>
        {table}
      </details>
    </section>
  );
}

/** Компактна зміна; без зміни — «0%», щоб підпис «до мин. міс.» не висів без значення. */
function Change({ delta, good }: { delta: MoneyDelta; good: 'up' | 'down' }) {
  return delta.delta.amount === 0n ? (
    <span className="delta muted small">0%</span>
  ) : (
    <DeltaBadge delta={delta} good={good} compact />
  );
}

export function DashboardView({ d, filtered }: { d: Dashboard; filtered: boolean }) {
  const { t, locale } = useI18n();
  const cur = d.currency;
  const prevName = fmtMonthKey(d.previousMonth.key, locale).toLowerCase();
  const yearAgoName = fmtMonthKey(d.yearAgoMonth.key, locale).toLowerCase();
  const tip = (v: unknown) => (typeof v === 'number' ? fmtMajor(v, cur, locale) : String(v));
  const axis = (v: unknown) => (typeof v === 'number' ? fmtAxis(v, locale) : String(v));
  const catName = (c: { name: string | null }) => c.name ?? t('summary.uncategorized');

  const cashflow = d.cashflow.map((p) => ({
    label: shortMonth(p.monthKey, locale),
    income: toMajor(p.income),
    expense: toMajor(p.expense),
    net: toMajor(p.net),
  }));
  const structure = d.summary.expenseByCategory.map((c, i) => ({
    name: `${c.icon ? `${c.icon} ` : ''}${catName(c)}`,
    value: toMajor(c.total),
    fill: colorAt(i),
  }));
  const daily = d.daily.map((p) => ({
    day: p.day,
    current: p.cumulative === null ? null : toMajor(p.cumulative),
    previous: p.previousCumulative === null ? null : toMajor(p.previousCumulative),
  }));
  const accountIds = [...new Set(d.netWorth.flatMap((p) => p.accounts.map((a) => a.accountId)))];
  const accountNames = new Map(
    d.netWorth.flatMap((p) => p.accounts.map((a) => [a.accountId, a.name] as const)),
  );
  const netWorth = d.netWorth.map((p) => {
    const row: Record<string, number | string> = { label: shortMonth(p.monthKey, locale) };
    for (const a of p.accounts) row[a.accountId] = a.value ? toMajor(a.value) : 0;
    return row;
  });
  const lastWorth = d.netWorth.at(-1);
  const yoyByCat = new Map(d.vsYearAgo.expenseByCategory.map((c) => [c.categoryId, c]));
  const comparison = d.vsPrevious.expenseByCategory.slice(0, 8).map((c) => ({
    name: catName(c),
    current: toMajor(c.current),
    previous: toMajor(c.previous),
  }));

  const pct = (c: CategoryDelta | undefined) =>
    c ? <DeltaBadge delta={c} good="down" compact /> : null;

  return (
    <>
      <div className="summary-cards">
        <div className="stat">
          <span className="muted small">{t('summary.income')}</span>
          <strong className="income">{fmtMoney(d.summary.income, locale)}</strong>
          <span className="deltas">
            <Change delta={d.vsPrevious.income} good="up" />{' '}
            <span className="muted small">{t('analytics.mom')}</span>{' '}
            <Change delta={d.vsYearAgo.income} good="up" />{' '}
            <span className="muted small">{t('analytics.yoy')}</span>
          </span>
        </div>
        <div className="stat">
          <span className="muted small">{t('summary.expense')}</span>
          <strong className="expense">{fmtMoney(d.summary.expense, locale)}</strong>
          <span className="deltas">
            <Change delta={d.vsPrevious.expense} good="down" />{' '}
            <span className="muted small">{t('analytics.mom')}</span>{' '}
            <Change delta={d.vsYearAgo.expense} good="down" />{' '}
            <span className="muted small">{t('analytics.yoy')}</span>
          </span>
        </div>
        <div className="stat">
          <span className="muted small">{t('summary.net')}</span>
          <strong>{fmtMoney(d.summary.net, locale, { sign: true })}</strong>
          <span className="muted small">
            {t('analytics.netWorthNow', {
              amount: lastWorth ? fmtMoney(lastWorth.total, locale) : '—',
            })}
          </span>
        </div>
      </div>
      {d.summary.transactionCount === 0 ? (
        <p className="muted">{filtered ? t('analytics.emptyFiltered') : t('summary.empty')}</p>
      ) : null}

      <div className="chart-grid">
        <ChartCard
          testId="chart-cashflow"
          title={t('analytics.cashflow')}
          hint={t('analytics.cashflowHint')}
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>{t('analytics.month')}</th>
                  <th>{t('summary.income')}</th>
                  <th>{t('summary.expense')}</th>
                  <th>{t('summary.net')}</th>
                </tr>
              </thead>
              <tbody>
                {d.cashflow.map((p) => (
                  <tr key={p.monthKey}>
                    <td>{fmtMonthKey(p.monthKey, locale)}</td>
                    <td>{fmtMoney(p.income, locale)}</td>
                    <td>{fmtMoney(p.expense, locale)}</td>
                    <td>{fmtMoney(p.net, locale, { sign: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <ResponsiveContainer width="100%" height={CHART_H}>
            <ComposedChart data={cashflow}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" fontSize={12} />
              <YAxis tickFormatter={axis} fontSize={12} width={64} />
              <Tooltip formatter={tip} />
              <Legend />
              <Bar
                dataKey="income"
                name={t('summary.income')}
                fill="var(--income)"
                radius={[4, 4, 0, 0]}
              />
              <Bar
                dataKey="expense"
                name={t('summary.expense')}
                fill="var(--expense)"
                radius={[4, 4, 0, 0]}
              />
              <Line
                dataKey="net"
                name={t('summary.net')}
                stroke="#1c2430"
                strokeWidth={2}
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          testId="chart-structure"
          title={t('analytics.structure')}
          table={
            <table className="data">
              <tbody>
                {d.summary.expenseByCategory.map((c) => (
                  <tr key={c.categoryId ?? 'none'}>
                    <td>{catName(c)}</td>
                    <td>{fmtMoney(c.total, locale)}</td>
                    <td>{Math.round(c.share * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          {structure.length === 0 ? (
            <p className="muted small">{t('summary.empty')}</p>
          ) : (
            <ResponsiveContainer width="100%" height={CHART_H}>
              <PieChart>
                <Pie
                  data={structure}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="55%"
                  outerRadius="85%"
                  paddingAngle={1}
                />
                <Tooltip formatter={tip} />
                <Legend layout="vertical" position="right" />
              </PieChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard
          testId="chart-daily"
          title={t('analytics.daily')}
          hint={t('analytics.dailyHint', { month: prevName })}
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>{t('analytics.day')}</th>
                  <th>{t('summary.expense')}</th>
                  <th>{t('analytics.cumulative')}</th>
                  <th>{t('analytics.previousCumulative')}</th>
                </tr>
              </thead>
              <tbody>
                {d.daily.map((p) => (
                  <tr key={p.date}>
                    <td>{fmtDate(p.date, locale)}</td>
                    <td>{fmtMoney(p.expense, locale)}</td>
                    <td>{p.cumulative ? fmtMoney(p.cumulative, locale) : '—'}</td>
                    <td>{p.previousCumulative ? fmtMoney(p.previousCumulative, locale) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <ResponsiveContainer width="100%" height={CHART_H}>
            <LineChart data={daily}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="day" fontSize={12} />
              <YAxis tickFormatter={axis} fontSize={12} width={64} />
              <Tooltip
                formatter={tip}
                labelFormatter={(l) =>
                  `${t('analytics.day')} ${typeof l === 'number' ? String(l) : ''}`
                }
              />
              <Legend />
              <Line
                dataKey="current"
                name={fmtMonthKey(d.month.key, locale)}
                stroke="var(--accent)"
                strokeWidth={2.5}
                dot={false}
                connectNulls={false}
              />
              <Line
                dataKey="previous"
                name={fmtMonthKey(d.previousMonth.key, locale)}
                stroke="#9aa5b1"
                strokeDasharray="5 4"
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          testId="chart-networth"
          title={t('analytics.netWorth')}
          hint={t('analytics.netWorthHint')}
          table={
            <table className="data">
              <thead>
                <tr>
                  <th>{t('analytics.month')}</th>
                  {accountIds.map((id) => (
                    <th key={id}>{accountNames.get(id)}</th>
                  ))}
                  <th>{t('analytics.total')}</th>
                </tr>
              </thead>
              <tbody>
                {d.netWorth.map((p) => (
                  <tr key={p.monthKey}>
                    <td>
                      {fmtDate(p.date, locale, { day: 'numeric', month: 'short', year: 'numeric' })}
                    </td>
                    {accountIds.map((id) => {
                      const a = p.accounts.find((x) => x.accountId === id);
                      return <td key={id}>{a?.value ? fmtMoney(a.value, locale) : '—'}</td>;
                    })}
                    <td>{fmtMoney(p.total, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          }
        >
          <ResponsiveContainer width="100%" height={CHART_H}>
            <AreaChart data={netWorth}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" fontSize={12} />
              <YAxis tickFormatter={axis} fontSize={12} width={64} />
              <Tooltip formatter={tip} />
              <Legend />
              {accountIds.map((id, i) => (
                <Area
                  key={id}
                  dataKey={id}
                  name={accountNames.get(id) ?? ''}
                  stackId="nw"
                  stroke={colorAt(i + 1)}
                  fill={colorAt(i + 1)}
                  fillOpacity={0.35}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
          {lastWorth && lastWorth.missing > 0 ? (
            <p className="muted small">
              {t('analytics.netWorthMissing', { n: lastWorth.missing })}
            </p>
          ) : null}
        </ChartCard>

        <ChartCard
          testId="chart-compare"
          title={t('analytics.compare')}
          hint={t('analytics.compareHint', { prev: prevName, yearAgo: yearAgoName })}
          table={<span className="muted small">{t('analytics.compareTableBelow')}</span>}
        >
          <ResponsiveContainer width="100%" height={CHART_H}>
            <BarChart data={comparison} layout="vertical" margin={{ left: 8 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" tickFormatter={axis} fontSize={12} />
              <YAxis type="category" dataKey="name" width={110} fontSize={12} />
              <Tooltip formatter={tip} />
              <Legend />
              <Bar dataKey="current" name={fmtMonthKey(d.month.key, locale)} fill="var(--accent)" />
              <Bar
                dataKey="previous"
                name={fmtMonthKey(d.previousMonth.key, locale)}
                fill="#9aa5b1"
              />
            </BarChart>
          </ResponsiveContainer>
          <table className="data compare-table" aria-label={t('analytics.compare')}>
            <thead>
              <tr>
                <th>{t('filters.category')}</th>
                <th>{fmtMonthKey(d.month.key, locale)}</th>
                <th>{t('analytics.mom')}</th>
                <th>{t('analytics.yoy')}</th>
              </tr>
            </thead>
            <tbody>
              {d.vsPrevious.expenseByCategory.map((c) => (
                <tr key={c.categoryId ?? 'none'}>
                  <td>{catName(c)}</td>
                  <td>{fmtMoney(c.current, locale)}</td>
                  <td>{pct(c)}</td>
                  <td>{pct(yoyByCat.get(c.categoryId))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ChartCard>

        <section className="card" data-testid="merchants">
          <h2>{t('analytics.merchants')}</h2>
          {d.merchants.length === 0 ? (
            <p className="muted small">{t('analytics.noMerchants')}</p>
          ) : (
            <table className="data">
              <tbody>
                {d.merchants.map((m, i) => (
                  <tr key={m.merchant}>
                    <td className="muted">{i + 1}</td>
                    <td>{m.merchant}</td>
                    <td className="muted small">{t('analytics.times', { n: m.count })}</td>
                    <td className="num">{fmtMoney(m.total, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
