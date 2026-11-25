import {
  type PriceChange,
  type RecurringFrequency,
  type RecurringPayment,
  type TransactionType,
  ValidationError,
  buildCategoryTree,
  today,
} from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { ErrorBanner, Field } from '../components/Field';
import { useToast } from '../components/Toast';
import { type Translate, errorMessage, useI18n } from '../i18n';
import { fmtDate, fmtMoney, moneyInputValue } from '../lib/format';
import { useHousehold } from '../lib/household';
import { invalidateMoney, keys, useAccounts, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';

interface PaymentForm {
  name: string;
  amount: string;
  type: TransactionType;
  accountId: string;
  categoryId: string;
  merchant: string;
  frequency: RecurringFrequency;
  intervalCount: string;
  startDate: string;
  remind: boolean;
  isShared: boolean;
}

const FREQUENCIES: readonly RecurringFrequency[] = ['weekly', 'monthly', 'yearly'];

function emptyForm(accountId: string, startDate: string): PaymentForm {
  return {
    name: '',
    amount: '',
    type: 'expense',
    accountId,
    categoryId: '',
    merchant: '',
    frequency: 'monthly',
    intervalCount: '1',
    startDate,
    remind: true,
    isShared: true,
  };
}

export function frequencyLabel(
  t: Translate,
  p: { frequency: RecurringFrequency; intervalCount: number },
): string {
  return p.intervalCount === 1
    ? t(`payments.freq.${p.frequency}`)
    : t(`payments.every.${p.frequency}`, { n: String(p.intervalCount) });
}

function pctText(c: PriceChange): string {
  const pct = Math.round(
    Number(((c.current.amount - c.previous.amount) * 1000n) / c.previous.amount) / 10,
  );
  return `${pct > 0 ? '+' : ''}${String(pct)}%`;
}

/** Регулярні платежі (фаза 7): розклад, «Записати»/«Пропустити», резерв, зміни цін. */
export function RecurringPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const accounts = useAccounts(household.id);
  const categories = useCategories(household.id);
  const hid = household.id;
  const k = keys.recurring(hid);
  const payments = useQuery({
    queryKey: [...k, 'list'],
    queryFn: () => services.recurring.list(hid),
  });
  const pending = useQuery({
    queryKey: [...k, 'pending'],
    queryFn: () => services.recurring.pending(hid),
  });
  const upcoming = useQuery({
    queryKey: [...k, 'upcoming'],
    queryFn: () => services.recurring.upcoming({ householdId: hid }),
  });
  const prices = useQuery({
    queryKey: [...k, 'prices'],
    queryFn: () => services.recurring.priceChanges({ householdId: hid }),
  });
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: k }),
      queryClient.invalidateQueries({ queryKey: keys.budgets(hid) }),
    ]);

  const active = (accounts.data ?? []).filter((a) => !a.archived && a.isActive);
  const firstAccount = active[0]?.id ?? '';
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<PaymentForm | null>(null);
  const f = form ?? emptyForm(firstAccount, today(household.settings.timeZone));
  const set = <K extends keyof PaymentForm>(key: K, v: PaymentForm[K]) => {
    setForm({ ...f, [key]: v });
  };
  const reset = () => {
    setEditing(null);
    setForm(null);
  };

  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: f.name,
        amount: f.amount,
        type: f.type,
        accountId: f.accountId,
        categoryId: f.categoryId === '' ? null : f.categoryId,
        merchant: f.merchant === '' ? null : f.merchant,
        frequency: f.frequency,
        intervalCount: Number(f.intervalCount),
        startDate: f.startDate,
        remind: f.remind,
        isShared: f.isShared,
      };
      return editing
        ? services.recurring.update(hid, editing, input)
        : services.recurring.create({ householdId: hid, ...input });
    },
    onSuccess: async () => {
      reset();
      await refresh();
    },
  });
  const fieldError = (field: string) =>
    save.error instanceof ValidationError && save.error.field === field
      ? errorMessage(t, save.error)
      : null;

  const toggle = useMutation({
    mutationFn: (p: RecurringPayment) =>
      services.recurring.update(hid, p.id, { active: !p.active }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => services.recurring.remove(id),
    onSuccess: refresh,
  });
  const record = useMutation({
    mutationFn: (v: { occurrenceId: string; payment: RecurringPayment }) =>
      services.recurring.record({ occurrenceId: v.occurrenceId }),
    onSuccess: async (tx, v) => {
      toast.show(
        t('payments.recorded', { name: v.payment.name, amount: fmtMoney(tx.amount, locale) }),
      );
      await Promise.all([refresh(), invalidateMoney(queryClient, hid)]);
    },
  });
  const skip = useMutation({
    mutationFn: (v: { occurrenceId: string; payment: RecurringPayment }) =>
      services.recurring.skip(v.occurrenceId),
    onSuccess: async (_r, v) => {
      toast.show(t('payments.skipped', { name: v.payment.name }));
      await refresh();
    },
  });
  const updateAmount = useMutation({
    mutationFn: (c: PriceChange & { paymentId: string }) =>
      services.recurring.update(hid, c.paymentId, { amount: c.current }),
    onSuccess: async (p) => {
      toast.show(t('payments.amountUpdated', { name: p.name }));
      await refresh();
    },
  });

  const tree = buildCategoryTree(categories.data ?? [], { kind: f.type });
  const accountName = (id: string) => active.find((a) => a.id === id)?.name ?? '';
  const paymentAmounts = new Map((payments.data ?? []).map((p) => [p.id, p.amount.amount]));
  const title = editing ? t('payments.editTitle') : t('payments.new');
  const listError =
    toggle.error ?? remove.error ?? record.error ?? skip.error ?? updateAmount.error;

  return (
    <div className="page">
      <div className="grid-2">
        <div className="stack">
          {(pending.data?.length ?? 0) > 0 && (
            <section className="card" aria-label={t('payments.pending')}>
              <h2>{t('payments.pending')}</h2>
              <ul className="payments-list">
                {pending.data?.map(({ occurrence, payment }) => (
                  <li key={occurrence.id}>
                    <strong>🔔 {payment.name}</strong>
                    <span>{fmtMoney(occurrence.amount, locale)}</span>
                    <span className="muted small">
                      {t('payments.dueOn', { date: fmtDate(occurrence.dueDate, locale) })}
                    </span>
                    <span className="actions">
                      <button
                        type="button"
                        className="primary"
                        disabled={record.isPending}
                        onClick={() => {
                          record.mutate({ occurrenceId: occurrence.id, payment });
                        }}
                      >
                        ✅ {t('payments.record')}
                      </button>
                      <button
                        type="button"
                        disabled={skip.isPending}
                        onClick={() => {
                          skip.mutate({ occurrenceId: occurrence.id, payment });
                        }}
                      >
                        ⏭ {t('payments.skip')}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="muted small">{t('payments.pendingHint')}</p>
            </section>
          )}
          <section className="card" aria-label={t('payments.title')}>
            <h2>{t('payments.title')}</h2>
            {payments.data?.length === 0 ? (
              <p className="empty">{t('payments.empty')}</p>
            ) : (
              <ul className="payments-list">
                {payments.data?.map((p) => (
                  <li key={p.id} className={p.active ? '' : 'paused'}>
                    <strong>{p.name}</strong>
                    <span className={p.type === 'income' ? 'income' : ''}>
                      {fmtMoney(p.amount, locale)}
                    </span>
                    <span className="muted small">
                      {frequencyLabel(t, p)} · {accountName(p.accountId)} ·{' '}
                      {p.active
                        ? t('payments.next', { date: fmtDate(p.nextDue, locale) })
                        : t('payments.paused')}
                      {p.remind ? ' · 🔔' : ''}
                    </span>
                    <span className="actions small">
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setEditing(p.id);
                          setForm({
                            name: p.name,
                            amount: moneyInputValue(p.amount),
                            type: p.type,
                            accountId: p.accountId,
                            categoryId: p.categoryId ?? '',
                            merchant: p.merchant ?? '',
                            frequency: p.frequency,
                            intervalCount: String(p.intervalCount),
                            startDate: p.anchorDate,
                            remind: p.remind,
                            isShared: p.isShared,
                          });
                        }}
                      >
                        {t('common.edit')}
                      </button>
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          toggle.mutate(p);
                        }}
                      >
                        {p.active ? t('payments.pause') : t('payments.resume')}
                      </button>
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          if (window.confirm(t('payments.deleteConfirm'))) remove.mutate(p.id);
                        }}
                      >
                        {t('common.delete')}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <ErrorBanner message={listError ? errorMessage(t, listError) : null} />
          </section>
          <section className="card" aria-label={t('payments.upcoming')}>
            <h2>{t('payments.upcoming')}</h2>
            {upcoming.data?.length === 0 ? (
              <p className="empty">{t('payments.upcomingEmpty')}</p>
            ) : (
              <ul className="plain-list">
                {upcoming.data?.map((u) => (
                  <li key={`${u.payment.id}:${u.dueDate}`}>
                    {fmtDate(u.dueDate, locale)} · {u.payment.name} — {fmtMoney(u.amount, locale)}
                    {u.occurrenceId ? ' 🔔' : ''}
                  </li>
                ))}
              </ul>
            )}
            <p className="muted small">{t('payments.reserveHint')}</p>
          </section>
          <section className="card" aria-label={t('payments.priceChanges')}>
            <h2>{t('payments.priceChanges')}</h2>
            {prices.data?.length === 0 ? (
              <p className="empty">{t('payments.noPriceChanges')}</p>
            ) : (
              <ul className="payments-list">
                {prices.data?.map((c) => {
                  const paymentId = c.paymentId;
                  const stale =
                    paymentId !== null && paymentAmounts.get(paymentId) !== c.current.amount;
                  return (
                    <li key={c.transactionId}>
                      <span>
                        {c.current.amount > c.previous.amount ? '📈' : '📉'}{' '}
                        {t('payments.priceChange', {
                          merchant: c.merchant,
                          from: fmtMoney(c.previous, locale),
                          to: fmtMoney(c.current, locale),
                          period: t(`payments.freq.${c.period}`),
                          pct: pctText(c),
                          date: fmtDate(c.changedOn, locale),
                        })}
                      </span>
                      {paymentId !== null && stale && (
                        <span className="actions">
                          <button
                            type="button"
                            disabled={updateAmount.isPending}
                            onClick={() => {
                              updateAmount.mutate({ ...c, paymentId });
                            }}
                          >
                            🔄 {t('payments.updateAmount')}
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="muted small">{t('payments.priceHint')}</p>
          </section>
        </div>
        <form
          className="card"
          aria-label={title}
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2>{title}</h2>
          <div className="segmented" role="group">
            {(['expense', 'income'] as const).map((type) => (
              <button
                key={type}
                type="button"
                className={f.type === type ? `active ${type}` : ''}
                onClick={() => {
                  setForm({ ...f, type, categoryId: '' });
                }}
              >
                {t(type === 'expense' ? 'tx.expense' : 'tx.income')}
              </button>
            ))}
          </div>
          <Field label={t('payments.name')} error={fieldError('name')}>
            <input
              value={f.name}
              onChange={(e) => {
                set('name', e.target.value);
              }}
            />
          </Field>
          <div className="row">
            <Field label={t('payments.amount')} error={fieldError('amount')}>
              <input
                inputMode="decimal"
                placeholder="0"
                value={f.amount}
                onChange={(e) => {
                  set('amount', e.target.value);
                }}
              />
            </Field>
            <Field label={t('payments.account')} error={fieldError('accountId')}>
              <select
                value={f.accountId}
                onChange={(e) => {
                  set('accountId', e.target.value);
                }}
              >
                {active.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.currency === household.settings.baseCurrency
                      ? a.name
                      : `${a.name} (${a.currency})`}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label={t('payments.category')} error={fieldError('categoryId')}>
            <select
              value={f.categoryId}
              onChange={(e) => {
                set('categoryId', e.target.value);
              }}
            >
              <option value="">{t('payments.noCategory')}</option>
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
          <Field label={t('payments.merchant')} error={fieldError('merchant')}>
            <input
              value={f.merchant}
              onChange={(e) => {
                set('merchant', e.target.value);
              }}
            />
          </Field>
          <div className="row">
            <Field label={t('payments.frequency')} error={fieldError('frequency')}>
              <select
                value={f.frequency}
                onChange={(e) => {
                  set('frequency', e.target.value as RecurringFrequency);
                }}
              >
                {FREQUENCIES.map((fr) => (
                  <option key={fr} value={fr}>
                    {t(`payments.freq.${fr}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('payments.interval')} error={fieldError('intervalCount')}>
              <input
                type="number"
                min={1}
                max={52}
                value={f.intervalCount}
                onChange={(e) => {
                  set('intervalCount', e.target.value);
                }}
              />
            </Field>
          </div>
          <Field label={t('payments.start')} error={fieldError('startDate')}>
            <input
              type="date"
              value={f.startDate}
              onChange={(e) => {
                set('startDate', e.target.value);
              }}
            />
          </Field>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={f.remind}
              onChange={(e) => {
                set('remind', e.target.checked);
              }}
            />{' '}
            {t('payments.remind')}
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={f.isShared}
              onChange={(e) => {
                set('isShared', e.target.checked);
              }}
            />{' '}
            {t('payments.shared')}
          </label>
          <ErrorBanner
            message={
              save.error && !(save.error instanceof ValidationError)
                ? errorMessage(t, save.error)
                : null
            }
          />
          <div className="row">
            <button type="submit" className="primary" disabled={save.isPending}>
              {t('common.save')}
            </button>
            {editing && (
              <button type="button" onClick={reset}>
                {t('common.cancel')}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
