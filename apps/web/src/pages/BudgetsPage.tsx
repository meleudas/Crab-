import {
  type BudgetLine,
  DEFAULT_WARN_PCT,
  ValidationError,
  abs,
  buildCategoryTree,
} from '@crab/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { ErrorBanner, Field } from '../components/Field';
import { MonthNav, useMonthParams } from '../components/MonthNav';
import { errorMessage, useI18n } from '../i18n';
import { fmtMoney, fmtMonthKey, moneyInputValue } from '../lib/format';
import { useHousehold } from '../lib/household';
import { keys, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';

const TOTAL = '__total';

export function BudgetsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const { month, setParam, startDay } = useMonthParams();
  const categories = useCategories(household.id);
  const overview = useQuery({
    queryKey: [...keys.budgets(household.id), month.key],
    queryFn: () => services.budgets.overview({ householdId: household.id, monthKey: month.key }),
    placeholderData: keepPreviousData,
  });

  const [target, setTarget] = useState(TOTAL);
  const [amount, setAmount] = useState('');
  const [warnPct, setWarnPct] = useState(String(DEFAULT_WARN_PCT));

  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.budgets(household.id) });
  const save = useMutation({
    mutationFn: () =>
      services.budgets.set({
        householdId: household.id,
        categoryId: target === TOTAL ? null : target,
        amount,
        warnPct: Number(warnPct),
        monthKey: month.key,
      }),
    onSuccess: async () => {
      setAmount('');
      await refresh();
    },
  });
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const history = useQuery({
    queryKey: [...keys.budgets(household.id), 'history', historyOf],
    queryFn: () => services.budgets.history(household.id, historyOf ?? ''),
    enabled: historyOf !== null,
  });
  const archive = useMutation({
    mutationFn: (budgetId: string) => services.budgets.remove(household.id, budgetId),
    onSuccess: refresh,
  });
  const edit = (line: BudgetLine) => {
    setTarget(line.budget.categoryId ?? TOTAL);
    setAmount(moneyInputValue(line.limit));
    setWarnPct(String(line.budget.warnPct));
    setHistoryOf(line.budget.id);
  };
  const fieldError = (field: string) =>
    save.error instanceof ValidationError && save.error.field === field
      ? errorMessage(t, save.error)
      : null;

  const setTitle = t('budgets.set', { month: fmtMonthKey(month.key, locale).toLowerCase() });
  const tree = buildCategoryTree(categories.data ?? [], { kind: 'expense' });
  const data = overview.data;
  const hasAny = Boolean(data?.total) || (data?.categories.length ?? 0) > 0;
  const lineProps = {
    onEdit: edit,
    onArchive: (id: string) => {
      archive.mutate(id);
    },
  };

  return (
    <div className="page">
      <div className="page-head">
        <MonthNav
          month={month}
          startDay={startDay}
          onChange={(key) => {
            setParam('m', key);
          }}
        />
      </div>
      <div className="grid-2">
        <section className="card" aria-label={t('budgets.title')}>
          <h2>{t('budgets.title')}</h2>
          {!hasAny ? (
            <p className="empty">{t('budgets.empty')}</p>
          ) : (
            <ul className="budgets">
              {data?.total && <BudgetRow line={data.total} {...lineProps} />}
              {data?.categories.map((l) => (
                <BudgetRow key={l.budget.id} line={l} {...lineProps} />
              ))}
            </ul>
          )}
          <p className="muted small">{t('budgets.note')}</p>
        </section>
        <form
          className="card"
          aria-label={setTitle}
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2>{setTitle}</h2>
          <Field label={t('budgets.category')} error={fieldError('categoryId')}>
            <select
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
              }}
            >
              <option value={TOTAL}>{t('budgets.total')}</option>
              {tree.map((root) => (
                <optgroup key={root.id} label={`${root.icon ?? ''} ${root.name}`.trim()}>
                  <option value={root.id}>{root.name}</option>
                  {root.children.map((c) => (
                    <option key={c.id} value={c.id}>
                      — {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <div className="row">
            <Field
              label={t('budgets.limit', { currency: household.settings.baseCurrency })}
              error={fieldError('amount')}
            >
              <input
                inputMode="decimal"
                value={amount}
                placeholder="0"
                onChange={(e) => {
                  setAmount(e.target.value);
                }}
              />
            </Field>
            <Field label={t('budgets.warnPct')} error={fieldError('warnPct')}>
              <input
                type="number"
                min={1}
                max={100}
                value={warnPct}
                onChange={(e) => {
                  setWarnPct(e.target.value);
                }}
              />
            </Field>
          </div>
          <ErrorBanner
            message={
              save.error && !(save.error instanceof ValidationError)
                ? errorMessage(t, save.error)
                : null
            }
          />
          <button type="submit" className="primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          <p className="muted small">{t('budgets.setHint')}</p>
          {historyOf !== null && (history.data?.length ?? 0) > 0 && (
            <div className="budget-history" aria-label={t('budgets.history')}>
              <h3>{t('budgets.history')}</h3>
              <ul>
                {history.data?.map((l) => (
                  <li key={l.month}>
                    <span>{t('budgets.fromMonth', { month: fmtMonthKey(l.month, locale) })}</span>
                    <strong>{fmtMoney(l.limit, locale)}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}

function BudgetRow({
  line,
  onEdit,
  onArchive,
}: {
  line: BudgetLine;
  onEdit: (line: BudgetLine) => void;
  onArchive: (budgetId: string) => void;
}) {
  const { t, locale } = useI18n();
  const name = line.category
    ? `${line.category.icon ? `${line.category.icon} ` : ''}${line.category.name}`
    : t('budgets.total');
  const width = Math.min(100, Math.max(2, Math.round(line.usedPct)));
  const over = line.remaining.amount < 0n;
  const hasCommitted = line.committed.amount > 0n;
  const limitMinor = line.limit.amount > 0n ? line.limit.amount : 1n;
  const projectedPct = Number((line.projected.amount * 1000n) / limitMinor) / 10;
  const committedWidth = hasCommitted
    ? Math.max(1, Math.min(100, Math.round(projectedPct)) - width)
    : 0;
  return (
    <li className={`budget ${line.status}${line.category ? '' : ' total'}`}>
      <div className="breakdown-head">
        <strong>{name}</strong>
        <span>
          {fmtMoney(line.spent, locale)} / {fmtMoney(line.limit, locale)}
        </span>
      </div>
      <div
        className="bar stacked"
        role="progressbar"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(line.usedPct)}
      >
        <span style={{ width: `${String(width)}%` }} />
        {committedWidth > 0 && (
          <span className="committed-part" style={{ width: `${String(committedWidth)}%` }} />
        )}
      </div>
      <div className="budget-foot small">
        <span className={`status ${line.status}`}>
          {t(`budgets.status.${line.status}`)} ·{' '}
          {line.usedPct.toLocaleString(locale === 'uk' ? 'uk-UA' : 'en-GB')}%
        </span>
        <span className={over ? 'expense' : 'muted'}>
          {over
            ? t('budgets.over', { amount: fmtMoney(abs(line.remaining), locale) })
            : t('budgets.left', { amount: fmtMoney(line.remaining, locale) })}
        </span>
        <span className="budget-actions">
          <button
            type="button"
            className="link"
            onClick={() => {
              onEdit(line);
            }}
          >
            {t('common.edit')}
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              onArchive(line.budget.id);
            }}
          >
            {t('common.archive')}
          </button>
        </span>
      </div>
      {hasCommitted && (
        <div className="small committed">
          {t('budgets.committed', { amount: fmtMoney(line.committed, locale) })} ·{' '}
          {t('budgets.projected', {
            amount: fmtMoney(line.projected, locale),
            status: t(`budgets.status.${line.projectedStatus}`),
          })}
        </div>
      )}
      <div className="muted small">
        {line.inherited
          ? t('budgets.inherited', { month: fmtMonthKey(line.limitMonth, locale) })
          : t('budgets.ownLimit')}
      </div>
    </li>
  );
}
