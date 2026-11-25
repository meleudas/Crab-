import {
  type CategoryDelta,
  type CategoryTotal,
  type LocalDate,
  type PeriodSummary,
  type PeriodTotalRow,
  type Transaction,
  buildCategoryTree,
  categoryWithDescendants,
  householdMonthOf,
  money,
  summarizePeriod,
  today as todayIn,
} from '@crab/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Info, Plus, ReceiptText, Search, Trash2, Wallet, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { DeltaBadge } from '../components/DeltaBadge';
import { OnboardingChecklist } from '../components/OnboardingChecklist';
import { TransactionForm } from '../components/TransactionForm';
import { useToast } from '../components/Toast';
import { FilterButton, FilterLayout } from '../components/ui/FilterPanel';
import { PeriodPicker, periodRange } from '../components/ui/PeriodPicker';
import { MultiSelect, Select, categoryOptions } from '../components/ui/Select';
import { EmptyState, Modal, PageHeader } from '../components/ui/primitives';
import { errorMessage, useI18n } from '../i18n';
import type { MessageKey } from '../i18n/uk';
import { EVENTS, on } from '../lib/commands';
import {
  EMPTY_FILTERS,
  SORTS,
  type SortKey,
  type TxFilters,
  activeFilterCount,
  applyClientFilters,
  dropUnknown,
  parseFilters,
  useUrlState,
  writeFilters,
} from '../lib/filters';
import { fmtDate, fmtMoney, fmtMonthTitle } from '../lib/format';
import { useHousehold } from '../lib/household';
import { arrowNav } from '../lib/hotkeys';
import { type Period, parsePeriod, periodBounds, writePeriod } from '../lib/period';
import { invalidateMoney, keys, useAccounts, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';
import { copyText } from '../lib/media';

const SORT_LABEL: Record<SortKey, MessageKey> = {
  '-date': 'sort.dateDesc',
  date: 'sort.dateAsc',
  '-amount': 'sort.amountDesc',
  amount: 'sort.amountAsc',
};

/** Зведення з уже відфільтрованих операцій (коли фільтри серверне зведення не покриває). */
function clientSummary(
  items: readonly Transaction[],
  categories: Parameters<typeof summarizePeriod>[1],
  base: Parameters<typeof summarizePeriod>[2],
): PeriodSummary {
  const rows = new Map<
    string,
    { type: Transaction['type']; categoryId: string | null; sum: bigint; count: number }
  >();
  for (const tx of items) {
    const k = `${tx.type}:${tx.categoryId ?? ''}`;
    const r = rows.get(k) ?? { type: tx.type, categoryId: tx.categoryId, sum: 0n, count: 0 };
    r.sum += tx.baseAmount.amount;
    r.count += 1;
    rows.set(k, r);
  }
  const totals: PeriodTotalRow[] = [...rows.values()].map((r) => ({
    type: r.type,
    categoryId: r.categoryId,
    totalMinor: r.sum,
    count: r.count,
  }));
  return summarizePeriod(totals, categories, base);
}

export function TransactionsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { params, update } = useUrlState();
  const startDay = household.settings.monthStartDay;
  const today = todayIn(household.settings.timeZone);
  const currentKey = householdMonthOf(today, startDay).key;
  const period = parsePeriod(params, currentKey, startDay);
  const bounds = periodBounds(period);
  const filters = parseFilters(params);
  const setFilters = (patch: Partial<TxFilters>) => {
    update((p) => writeFilters(p, { ...parseFilters(p), ...patch }));
  };
  const setPeriod = (next: Period) => {
    update((p) => {
      writePeriod(p, next, currentKey);
      return p;
    });
  };

  const accounts = useAccounts(household.id);
  const categories = useCategories(household.id);
  const members = useQuery({
    queryKey: keys.members(household.id),
    queryFn: () => services.households.members(household.id),
  });

  // Невідомі id із чужого посилання: прибираємо з URL і кажемо про це.
  const [droppedNotice, setDroppedNotice] = useState(0);
  useEffect(() => {
    if (!accounts.data || !categories.data || !members.data) return;
    const { filters: kept, dropped } = dropUnknown(parseFilters(params), {
      accounts: new Set(accounts.data.map((a) => a.id)),
      categories: new Set(categories.data.map((c) => c.id)),
      members: new Set(members.data.map((m) => m.userId)),
    });
    if (dropped > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- синхронізація з даними, що прийшли з сервера
      setDroppedNotice(dropped);
      update((p) => writeFilters(p, kept));
    }
  }, [accounts.data, categories.data, members.data, params]); // eslint-disable-line react-hooks/exhaustive-deps

  // Сервер фільтрує період, тип, видимість і одиничний рахунок; решта — на клієнті.
  const isShared = filters.vis === 'shared' ? true : filters.vis === 'personal' ? false : undefined;
  const serverFilter = {
    householdId: household.id,
    from: bounds.from,
    to: bounds.to,
    ...(filters.accounts.length === 1 && filters.accounts[0]
      ? { accountId: filters.accounts[0] }
      : {}),
    ...(isShared !== undefined ? { isShared } : {}),
    ...(filters.type ? { type: filters.type } : {}),
  };
  const list = useQuery({
    queryKey: [...keys.transactions(household.id), serverFilter],
    queryFn: () => services.transactions.list(serverFilter),
    placeholderData: keepPreviousData,
  });
  const clientOnly =
    filters.accounts.length > 1 ||
    filters.categories.length > 0 ||
    filters.members.length > 0 ||
    filters.type !== '' ||
    filters.min !== '' ||
    filters.max !== '' ||
    filters.q.trim() !== '';
  const compareFilter = {
    householdId: household.id,
    monthKey: period.kind === 'month' ? period.month.key : currentKey,
    ...(filters.accounts.length === 1 && filters.accounts[0]
      ? { accountId: filters.accounts[0] }
      : {}),
    ...(isShared !== undefined ? { isShared } : {}),
  };
  // Порівняння «місяць до місяця» — лише для цілого місяця без клієнтських фільтрів.
  const comparison = useQuery({
    queryKey: [...keys.summary(household.id), 'compare', compareFilter],
    queryFn: () => services.transactions.compare(compareFilter),
    placeholderData: keepPreviousData,
    enabled: period.kind === 'month' && !clientOnly,
  });

  const accountById = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  const categoryById = new Map((categories.data ?? []).map((c) => [c.id, c]));
  const memberById = new Map((members.data ?? []).map((m) => [m.userId, m]));
  const tree = buildCategoryTree(categories.data ?? []);
  const categoryIds = useMemo(
    () =>
      filters.categories.length && categories.data
        ? new Set(filters.categories.flatMap((id) => categoryWithDescendants(categories.data, id)))
        : null,
    [filters.categories, categories.data],
  );
  const items = applyClientFilters(list.data?.items ?? [], filters, {
    categoryIds,
    search: (tx) => {
      const cat = tx.categoryId ? categoryById.get(tx.categoryId) : undefined;
      return [tx.merchant, tx.note, cat?.name, accountById.get(tx.accountId)?.name].join(' ');
    },
  });
  const base = household.settings.baseCurrency;
  const cmp = period.kind === 'month' && !clientOnly ? comparison.data : undefined;
  const useServer = cmp !== undefined;
  const summary: PeriodSummary | undefined = cmp
    ? cmp.current
    : list.data
      ? clientSummary(items, categories.data ?? [], base)
      : undefined;
  const prevTitle = cmp ? fmtMonthTitle(cmp.previousMonth.end, locale) : '';
  const deltaById = new Map<string | null, CategoryDelta>(
    (cmp?.expenseByCategory ?? []).map((d) => [d.categoryId, d]),
  );

  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  const noAccounts = accounts.data?.length === 0;
  const startNew = () => {
    if (noAccounts) {
      toast.show(t('tx.needAccount'));
      void navigate('/accounts');
      return;
    }
    setEditing('new');
  };
  useEffect(() => on(EVENTS.newTransaction, startNew));
  // `?new=1` — команда «Нова операція» з іншої сторінки.
  useEffect(() => {
    if (params.get('new') !== '1' || !accounts.data) return;
    update((p) => {
      p.delete('new');
      return p;
    });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- одноразова команда з URL
    startNew();
  }, [params, accounts.data]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const count = activeFilterCount(filters);
  const copyLink = () => {
    const url = window.location.href;
    void copyText(url).then((ok) => {
      if (ok) toast.show(t('filters.linkCopied'));
      else window.prompt(t('filters.copyLink'), url);
    });
  };

  const chips: { key: string; label: string; clear: () => void }[] = [
    ...filters.accounts.map((id) => ({
      key: `acc-${id}`,
      label: `${t('filters.account')}: ${accountById.get(id)?.name ?? '…'}`,
      clear: () => {
        setFilters({ accounts: filters.accounts.filter((x) => x !== id) });
      },
    })),
    ...filters.categories.map((id) => ({
      key: `cat-${id}`,
      label: `${t('filters.category')}: ${categoryById.get(id)?.name ?? '…'}`,
      clear: () => {
        setFilters({ categories: filters.categories.filter((x) => x !== id) });
      },
    })),
    ...filters.members.map((id) => ({
      key: `who-${id}`,
      label: `${t('filters.member')}: ${memberById.get(id)?.displayName ?? '…'}`,
      clear: () => {
        setFilters({ members: filters.members.filter((x) => x !== id) });
      },
    })),
    ...(filters.type
      ? [
          {
            key: 'type',
            label: t(filters.type === 'income' ? 'tx.income' : 'tx.expense'),
            clear: () => {
              setFilters({ type: '' });
            },
          },
        ]
      : []),
    ...(filters.vis
      ? [
          {
            key: 'vis',
            label: t(filters.vis === 'shared' ? 'filters.shared' : 'filters.personal'),
            clear: () => {
              setFilters({ vis: '' });
            },
          },
        ]
      : []),
    ...(filters.min || filters.max
      ? [
          {
            key: 'amount',
            label: `${t('filters.amount')}: ${filters.min || '0'} – ${filters.max || '∞'}`,
            clear: () => {
              setFilters({ min: '', max: '' });
            },
          },
        ]
      : []),
    ...(filters.q.trim()
      ? [
          {
            key: 'q',
            label: `«${filters.q.trim()}»`,
            clear: () => {
              setFilters({ q: '' });
            },
          },
        ]
      : []),
  ];

  const panel = (
    <div className="filter-fields">
      <label className="field">
        <span className="field-label">{t('filters.search')}</span>
        <span className="input-icon">
          <Search size={16} aria-hidden />
          <input
            data-filter-search
            type="search"
            value={filters.q}
            placeholder={t('filters.searchPlaceholder')}
            onChange={(e) => {
              setFilters({ q: e.target.value });
            }}
          />
        </span>
      </label>
      <div className="field">
        <span className="field-label">{t('period.label')}</span>
        <PeriodPicker
          value={period}
          onChange={setPeriod}
          today={today}
          startDay={startDay}
          compact
        />
      </div>
      <div className="field">
        <span className="field-label">{t('tx.type')}</span>
        <div className="segmented full" role="radiogroup" aria-label={t('tx.type')}>
          {(['', 'expense', 'income'] as const).map((k) => (
            <button
              key={k || 'all'}
              type="button"
              role="radio"
              aria-checked={filters.type === k}
              className={filters.type === k ? `active ${k}` : k}
              onClick={() => {
                setFilters({ type: k });
              }}
            >
              {t(k === '' ? 'common.all' : k === 'expense' ? 'tx.expense' : 'tx.income')}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label">{t('filters.account')}</span>
        <MultiSelect
          aria-label={t('filters.account')}
          options={(accounts.data ?? []).map((a) => ({
            value: a.id,
            label: a.name,
            hint: a.currency === base ? undefined : a.currency,
          }))}
          value={filters.accounts}
          onChange={(v) => {
            setFilters({ accounts: v });
          }}
          placeholder={t('filters.allAccounts')}
          clearable
        />
      </div>
      <div className="field">
        <span className="field-label">{t('filters.category')}</span>
        <MultiSelect
          aria-label={t('filters.category')}
          options={categoryOptions(tree)}
          value={filters.categories}
          onChange={(v) => {
            setFilters({ categories: v });
          }}
          placeholder={t('filters.allCategories')}
          searchable
          clearable
        />
      </div>
      {(members.data ?? []).length > 1 && (
        <div className="field">
          <span className="field-label">{t('filters.member')}</span>
          <MultiSelect
            aria-label={t('filters.member')}
            options={(members.data ?? []).map((m) => ({ value: m.userId, label: m.displayName }))}
            value={filters.members}
            onChange={(v) => {
              setFilters({ members: v });
            }}
            placeholder={t('filters.allMembers')}
            clearable
          />
        </div>
      )}
      <div className="field">
        <span className="field-label">{t('filters.visibility')}</span>
        <Select
          aria-label={t('filters.visibility')}
          options={[
            { value: '', label: t('common.all') },
            { value: 'shared', label: t('filters.shared') },
            { value: 'personal', label: t('filters.personal') },
          ]}
          value={filters.vis}
          onChange={(v) => {
            setFilters({ vis: v as TxFilters['vis'] });
          }}
        />
      </div>
      <fieldset className="field">
        <legend className="field-label">{t('filters.amountIn', { currency: base })}</legend>
        <div className="range-inputs">
          <input
            inputMode="decimal"
            aria-label={t('filters.min')}
            placeholder={t('filters.min')}
            value={filters.min}
            onChange={(e) => {
              setFilters({ min: e.target.value.replace(',', '.').replace(/[^\d.]/g, '') });
            }}
          />
          <span aria-hidden>–</span>
          <input
            inputMode="decimal"
            aria-label={t('filters.max')}
            placeholder={t('filters.max')}
            value={filters.max}
            onChange={(e) => {
              setFilters({ max: e.target.value.replace(',', '.').replace(/[^\d.]/g, '') });
            }}
          />
        </div>
      </fieldset>
    </div>
  );

  const grouped = filters.sort.endsWith('date')
    ? groupByDate(items, filters.sort === 'date')
    : null;
  const renderRow = (tx: Transaction) => {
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
          data-nav-item
          onClick={() => {
            setEditing(tx);
          }}
        >
          <span className="tx-title">
            {tx.merchant ?? cat?.name ?? t(tx.type === 'income' ? 'tx.income' : 'tx.expense')}
          </span>
          <span className="tx-sub">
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
            <span className="muted small"> ≈ {fmtMoney(tx.baseAmount, locale)}</span>
          )}
        </span>
        <button
          type="button"
          className="icon-btn row-action"
          aria-label={t('common.delete')}
          title={t('common.delete')}
          onClick={() => {
            remove.mutate(tx.id);
          }}
        >
          <Trash2 size={16} aria-hidden />
        </button>
      </li>
    );
  };

  const stat = (label: MessageKey, value: string, cls: string, delta?: React.ReactNode) => (
    <div className="stat-card">
      <span className="stat-label">{t(label)}</span>
      <strong className={`stat-value ${cls}`}>{value}</strong>
      <span className="stat-foot">{delta ?? (useServer ? null : t('summary.byFilters'))}</span>
    </div>
  );

  return (
    <div className="page">
      <PageHeader
        title={t('nav.transactions')}
        subtitle={t('tx.subtitle', { range: periodRange(period, locale) })}
        actions={
          <PeriodPicker value={period} onChange={setPeriod} today={today} startDay={startDay} />
        }
      />
      <OnboardingChecklist />
      <FilterLayout
        id="transactions"
        title={t('filters.title')}
        activeCount={count}
        onReset={() => {
          update((p) => writeFilters(p, EMPTY_FILTERS));
        }}
        onCopyLink={copyLink}
        panel={panel}
      >
        {droppedNotice > 0 && (
          <div className="notice" role="status">
            <Info size={16} aria-hidden />
            <span>{t('filters.dropped', { n: droppedNotice })}</span>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={t('common.close')}
              onClick={() => {
                setDroppedNotice(0);
              }}
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        )}
        <section className="stat-grid" aria-label="summary">
          {stat(
            'summary.income',
            fmtMoney(summary?.income ?? money(0n, base), locale),
            'income',
            cmp ? <DeltaBadge delta={cmp.income} good="up" vs={prevTitle} /> : undefined,
          )}
          {stat(
            'summary.expense',
            fmtMoney(summary?.expense ?? money(0n, base), locale),
            'expense',
            cmp ? <DeltaBadge delta={cmp.expense} good="down" vs={prevTitle} /> : undefined,
          )}
          {stat(
            'summary.net',
            fmtMoney(summary?.net ?? money(0n, base), locale, { sign: true }),
            '',
            cmp ? <DeltaBadge delta={cmp.net} good="up" vs={prevTitle} /> : undefined,
          )}
        </section>

        <div className="toolbar">
          <FilterButton id="transactions" count={count} />
          <div className="chips" aria-label={t('filters.active')}>
            {chips.map((c) => (
              <span key={c.key} className="filter-chip">
                {c.label}
                <button
                  type="button"
                  aria-label={t('filters.removeChip', { name: c.label })}
                  onClick={c.clear}
                >
                  <X size={12} aria-hidden />
                </button>
              </span>
            ))}
            {chips.length > 1 && (
              <button
                type="button"
                className="link sm"
                onClick={() => {
                  update((p) => writeFilters(p, { ...EMPTY_FILTERS, sort: filters.sort }));
                }}
              >
                {t('filters.reset')}
              </button>
            )}
          </div>
          <div className="toolbar-end">
            <Select
              aria-label={t('sort.label')}
              size="sm"
              options={SORTS.map((s) => ({ value: s, label: t(SORT_LABEL[s]) }))}
              value={filters.sort}
              onChange={(v) => {
                setFilters({ sort: v as SortKey });
              }}
            />
          </div>
        </div>

        <div className="main-grid">
          <section className="card" aria-label={t('tx.listLabel')}>
            <div className="card-head">
              <h2>{t('tx.listLabel')}</h2>
              <span className="muted small">{t('tx.count', { n: items.length })}</span>
            </div>
            {list.isLoading ? (
              <div className="skeleton-list" aria-label={t('common.loading')}>
                {[0, 1, 2, 3].map((i) => (
                  <span key={i} className="skeleton" />
                ))}
              </div>
            ) : noAccounts ? (
              <EmptyState
                icon={<Wallet size={28} />}
                title={t('tx.emptyNoAccountsTitle')}
                text={t('tx.emptyNoAccounts')}
                action={
                  <Link to="/accounts" className="button primary">
                    {t('accounts.new')}
                  </Link>
                }
              />
            ) : items.length === 0 ? (
              <EmptyState
                icon={<ReceiptText size={28} />}
                title={count > 0 ? t('tx.empty') : t('tx.emptyPeriodTitle')}
                text={count > 0 ? t('tx.emptyFiltersHint') : t('tx.emptyPeriod')}
                action={
                  count > 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        update((p) => writeFilters(p, EMPTY_FILTERS));
                      }}
                    >
                      {t('filters.reset')}
                    </button>
                  ) : (
                    <button type="button" className="primary" onClick={startNew}>
                      <Plus size={16} aria-hidden />
                      {t('tx.new')}
                    </button>
                  )
                }
              />
            ) : grouped ? (
              <ul className="tx-list" onKeyDown={arrowNav}>
                {grouped.map(([date, dayItems]) => (
                  <li key={date}>
                    <h3 className="day">
                      {fmtDate(date, locale, { weekday: 'short', day: 'numeric', month: 'long' })}
                    </h3>
                    <ul>{dayItems.map(renderRow)}</ul>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="tx-list flat-rows" onKeyDown={arrowNav}>
                {items.map(renderRow)}
              </ul>
            )}
          </section>

          <section className="card" aria-label={t('summary.byCategory')}>
            <div className="card-head">
              <h2>{t('summary.byCategory')}</h2>
            </div>
            {(summary?.expenseByCategory ?? []).length === 0 ? (
              <EmptyState compact title={t('summary.empty')} text={t('summary.emptyHint')} />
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
              const gone = (cmp?.expenseByCategory ?? []).filter((d) => d.current.amount === 0n);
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
      </FilterLayout>

      <Modal
        open={editing !== null && accounts.data !== undefined && categories.data !== undefined}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
        title={editing === 'new' ? t('tx.new') : t('tx.edit')}
        hideTitle
      >
        {editing && accounts.data && categories.data && (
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
        )}
      </Modal>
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

function groupByDate(
  items: readonly Transaction[],
  ascending: boolean,
): [LocalDate, Transaction[]][] {
  const map = new Map<LocalDate, Transaction[]>();
  for (const tx of items) {
    const list = map.get(tx.localDate) ?? [];
    list.push(tx);
    map.set(tx.localDate, list);
  }
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1) * (ascending ? -1 : 1));
}
