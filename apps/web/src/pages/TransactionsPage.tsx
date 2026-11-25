import {
  type CategoryDelta,
  type CategoryTotal,
  type LocalDate,
  type Transaction,
  buildCategoryTree,
  money,
} from '@crab/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { DeltaBadge } from '../components/DeltaBadge';
import { MonthNav, useMonthParams } from '../components/MonthNav';
import { TransactionForm } from '../components/TransactionForm';
import { useToast } from '../components/Toast';
import { errorMessage, useI18n } from '../i18n';
import { fmtDate, fmtMoney, fmtMonthTitle } from '../lib/format';
import { useHousehold } from '../lib/household';
import { invalidateMoney, keys, useAccounts, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';

export function TransactionsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { month, params, setParam, startDay } = useMonthParams();
  const accountId = params.get('account') ?? '';
  const categoryId = params.get('category') ?? '';
  const visibility = params.get('visibility') ?? '';
  const isShared = visibility === 'shared' ? true : visibility === 'personal' ? false : undefined;

  const accounts = useAccounts(household.id);
  const categories = useCategories(household.id);
  const filter = {
    householdId: household.id,
    monthKey: month.key,
    ...(accountId ? { accountId } : {}),
    ...(isShared !== undefined ? { isShared } : {}),
  };
  const list = useQuery({
    queryKey: [...keys.transactions(household.id), filter, categoryId],
    queryFn: () => services.transactions.list({ ...filter, ...(categoryId ? { categoryId } : {}) }),
    placeholderData: keepPreviousData,
  });
  // Зведення місяця разом із попереднім — для порівняння «місяць до місяця».
  const comparison = useQuery({
    queryKey: [...keys.summary(household.id), 'compare', filter],
    queryFn: () => services.transactions.compare(filter),
    placeholderData: keepPreviousData,
  });
  const summary = comparison.data?.current;
  const prevTitle = comparison.data ? fmtMonthTitle(comparison.data.previousMonth.end, locale) : '';
  const deltaById = new Map<string | null, CategoryDelta>(
    (comparison.data?.expenseByCategory ?? []).map((d) => [d.categoryId, d]),
  );

  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);

  const undo = (id: string) => async () => {
    await services.transactions.undo(id);
    await invalidateMoney(queryClient, household.id);
  };
  const remove = useMutation({
    mutationFn: (id: string) => services.transactions.remove(id),
    onSuccess: async (tx) => {
      await invalidateMoney(queryClient, household.id);
      toast.show(t('toast.deleted'), { label: t('toast.undo'), run: undo(tx.id) });
    },
    onError: (error) => {
      toast.show(errorMessage(t, error));
    },
  });

  const accountById = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  const categoryById = new Map((categories.data ?? []).map((c) => [c.id, c]));
  const tree = buildCategoryTree(categories.data ?? []);
  const grouped = groupByDate(list.data?.items ?? []);
  const base = household.settings.baseCurrency;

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
        <button
          type="button"
          className="primary"
          disabled={(accounts.data ?? []).length === 0}
          onClick={() => {
            setEditing('new');
          }}
        >
          {t('tx.add')}
        </button>
      </div>

      <section className="summary-cards" aria-label="summary">
        <div className="stat">
          <span className="muted">{t('summary.income')}</span>
          <strong className="income">{fmtMoney(summary?.income ?? money(0n, base), locale)}</strong>
          {comparison.data && (
            <DeltaBadge delta={comparison.data.income} good="up" vs={prevTitle} />
          )}
        </div>
        <div className="stat">
          <span className="muted">{t('summary.expense')}</span>
          <strong className="expense">
            {fmtMoney(summary?.expense ?? money(0n, base), locale)}
          </strong>
          {comparison.data && (
            <DeltaBadge delta={comparison.data.expense} good="down" vs={prevTitle} />
          )}
        </div>
        <div className="stat">
          <span className="muted">{t('summary.net')}</span>
          <strong>{fmtMoney(summary?.net ?? money(0n, base), locale, { sign: true })}</strong>
          {comparison.data && <DeltaBadge delta={comparison.data.net} good="up" vs={prevTitle} />}
        </div>
      </section>

      <div className="grid-2">
        <section className="card">
          <div className="filters">
            <select
              aria-label={t('filters.account')}
              value={accountId}
              onChange={(e) => {
                setParam('account', e.target.value);
              }}
            >
              <option value="">
                {t('filters.account')}: {t('common.all')}
              </option>
              {(accounts.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t('filters.category')}
              value={categoryId}
              onChange={(e) => {
                setParam('category', e.target.value);
              }}
            >
              <option value="">
                {t('filters.category')}: {t('common.all')}
              </option>
              {tree.map((root) => (
                <optgroup key={root.id} label={root.name}>
                  <option value={root.id}>{root.name}</option>
                  {root.children.map((c) => (
                    <option key={c.id} value={c.id}>
                      — {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <select
              aria-label={t('filters.visibility')}
              value={visibility}
              onChange={(e) => {
                setParam('visibility', e.target.value);
              }}
            >
              <option value="">
                {t('filters.visibility')}: {t('common.all')}
              </option>
              <option value="shared">{t('filters.shared')}</option>
              <option value="personal">{t('filters.personal')}</option>
            </select>
          </div>

          {list.isLoading ? (
            <p className="muted">{t('common.loading')}</p>
          ) : grouped.length === 0 ? (
            <p className="empty">{t('tx.empty')}</p>
          ) : (
            <ul className="tx-list">
              {grouped.map(([date, items]) => (
                <li key={date}>
                  <h3 className="day">
                    {fmtDate(date, locale, { weekday: 'short', day: 'numeric', month: 'long' })}
                  </h3>
                  <ul>
                    {items.map((tx) => {
                      const cat = tx.categoryId ? categoryById.get(tx.categoryId) : undefined;
                      const parent = cat?.parentId ? categoryById.get(cat.parentId) : undefined;
                      return (
                        <li key={tx.id} className="tx-row">
                          <span className="tx-icon" aria-hidden>
                            {cat?.icon ?? parent?.icon ?? (tx.type === 'income' ? '💰' : '•')}
                          </span>
                          <button
                            type="button"
                            className="tx-main"
                            onClick={() => {
                              setEditing(tx);
                            }}
                          >
                            <span className="tx-title">
                              {tx.merchant ??
                                cat?.name ??
                                t(tx.type === 'income' ? 'tx.income' : 'tx.expense')}
                            </span>
                            <span className="muted small">
                              {[
                                cat ? (parent ? `${parent.name} › ${cat.name}` : cat.name) : null,
                                accountById.get(tx.accountId)?.name,
                                tx.isShared ? null : t('tx.personal'),
                                tx.source === 'telegram_voice'
                                  ? t('tx.sourceVoice')
                                  : tx.source === 'telegram_text'
                                    ? t('tx.sourceTelegram')
                                    : tx.source === 'receipt'
                                      ? t('tx.sourceReceipt')
                                      : null,
                                tx.note,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </button>
                          <span className={`tx-amount ${tx.type}`}>
                            {tx.type === 'income' ? '+' : '−'}
                            {fmtMoney(tx.amount, locale)}
                            {tx.amount.currency !== base && (
                              <span className="muted small">
                                {' '}
                                ≈ {fmtMoney(tx.baseAmount, locale)}
                              </span>
                            )}
                          </span>
                          <button
                            type="button"
                            className="icon"
                            aria-label={t('common.delete')}
                            onClick={() => {
                              remove.mutate(tx.id);
                            }}
                          >
                            🗑
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <h2>{t('summary.byCategory')}</h2>
          {(summary?.expenseByCategory ?? []).length === 0 ? (
            <p className="empty">{t('summary.empty')}</p>
          ) : (
            <ul className="breakdown">
              {(summary?.expenseByCategory ?? []).map((c) => (
                <BreakdownRow
                  key={c.categoryId ?? 'none'}
                  item={c}
                  delta={deltaById.get(c.categoryId)}
                />
              ))}
            </ul>
          )}
          {(() => {
            const gone = (comparison.data?.expenseByCategory ?? []).filter(
              (d) => d.current.amount === 0n,
            );
            return gone.length > 0 ? (
              <p className="muted small">
                {t('compare.gone', { month: prevTitle })}{' '}
                {gone
                  .map(
                    (d) =>
                      `${d.name ?? t('summary.uncategorized')} (${fmtMoney(d.previous, locale)})`,
                  )
                  .join(', ')}
              </p>
            ) : null;
          })()}
        </section>
      </div>

      {editing && accounts.data && categories.data && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setEditing(null);
          }}
        >
          <div
            className="modal"
            role="dialog"
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <TransactionForm
              household={household}
              accounts={accounts.data}
              categories={categories.data}
              {...(editing === 'new' ? {} : { transaction: editing })}
              onCancel={() => {
                setEditing(null);
              }}
              onSaved={(tx, kind) => {
                setEditing(null);
                void invalidateMoney(queryClient, household.id);
                toast.show(t(kind === 'created' ? 'toast.created' : 'toast.updated'), {
                  label: t('toast.undo'),
                  run: undo(tx.id),
                });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function BreakdownRow({ item, delta }: { item: CategoryTotal; delta: CategoryDelta | undefined }) {
  const { t, locale } = useI18n();
  return (
    <li>
      <div className="breakdown-head">
        <span>
          {item.icon ? `${item.icon} ` : ''}
          {item.name ?? t('summary.uncategorized')}
        </span>
        <span>
          {fmtMoney(item.total, locale)}
          {delta && <DeltaBadge delta={delta} good="down" compact />}
        </span>
      </div>
      <div className="bar" aria-hidden>
        <span style={{ width: `${String(Math.max(2, Math.round(item.share * 100)))}%` }} />
      </div>
      {item.children.length > 0 && (
        <ul className="breakdown-children">
          {item.children.map((c) => (
            <li key={c.categoryId ?? 'none'} className="muted small">
              <span>{c.name}</span>
              <span>{fmtMoney(c.total, locale)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function groupByDate(items: readonly Transaction[]): [LocalDate, Transaction[]][] {
  const map = new Map<LocalDate, Transaction[]>();
  for (const tx of items) {
    const list = map.get(tx.localDate) ?? [];
    list.push(tx);
    map.set(tx.localDate, list);
  }
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
}
