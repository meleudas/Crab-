import type { Transfer } from '@crab/core';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { MonthNav, useMonthParams } from '../components/MonthNav';
import { useToast } from '../components/Toast';
import { TransferForm } from '../components/TransferForm';
import { errorMessage, useI18n } from '../i18n';
import { fmtDate, fmtMoney, fmtRate } from '../lib/format';
import { useHousehold } from '../lib/household';
import { invalidateMoney, keys, useAccounts } from '../lib/queries';
import { displayRate } from '@crab/core';
import { useServices } from '../lib/services';
import { Select } from '../components/ui/Select';
import { EmptyState, Modal, PageHeader } from '../components/ui/primitives';
import { ArrowLeftRight } from 'lucide-react';

export function TransfersPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { month, params, setParam, startDay } = useMonthParams();
  const accountId = params.get('account') ?? '';
  const accounts = useAccounts(household.id);
  const query = {
    householdId: household.id,
    monthKey: month.key,
    ...(accountId ? { accountId } : {}),
  };
  const list = useQuery({
    queryKey: [...keys.transfers(household.id), query],
    queryFn: () => services.transfers.list(query),
    placeholderData: keepPreviousData,
  });
  const [editing, setEditing] = useState<Transfer | 'new' | null>(null);

  const undo = (id: string) => async () => {
    await services.transfers.undo(id);
    await invalidateMoney(queryClient, household.id);
  };
  const remove = useMutation({
    mutationFn: (id: string) => services.transfers.remove(id),
    onSuccess: async (tr) => {
      await invalidateMoney(queryClient, household.id);
      toast.show(t('transfers.deleted'), { label: t('toast.undo'), run: undo(tr.id) });
    },
    onError: (error) => {
      toast.show(errorMessage(t, error));
    },
  });

  const accountById = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  const rateText = (tr: Transfer) => {
    if (!tr.fxRate) return null;
    const r = displayRate(
      tr.fxRate,
      tr.fromAmount.currency,
      tr.toAmount.currency,
      household.settings.baseCurrency,
    );
    return t(tr.fxRateSource === 'nbu' ? 'transfers.rateNbu' : 'transfers.rateManual', {
      rate: fmtRate(r.value, locale),
      unit: r.unit,
      quote: r.quote,
    });
  };
  const items = list.data?.items ?? [];
  const canTransfer = (accounts.data ?? []).length >= 2;

  return (
    <div className="page">
      <PageHeader
        title={t('nav.transfers')}
        subtitle={t('transfers.subtitle')}
        actions={
          <>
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
              disabled={!canTransfer}
              title={canTransfer ? undefined : t('transfers.needTwo')}
              onClick={() => {
                setEditing('new');
              }}
            >
              {t('transfers.add')}
            </button>
          </>
        }
      />

      <section className="card">
        <div className="filters single">
          <Select
            aria-label={t('filters.account')}
            value={accountId}
            onChange={(v) => {
              setParam('account', v);
            }}
            placeholder={t('filters.allAccounts')}
            clearable
            options={(accounts.data ?? []).map((a) => ({ value: a.id, label: a.name }))}
          />
        </div>
        <p className="muted small">{t('transfers.notInSummary')}</p>
        {list.isLoading ? (
          <p className="muted">{t('common.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<ArrowLeftRight size={28} />}
            title={canTransfer ? t('transfers.empty') : t('transfers.needTwo')}
          />
        ) : (
          <ul className="tx-list flat">
            {items.map((tr) => {
              const cross = tr.fromAmount.currency !== tr.toAmount.currency;
              return (
                <li key={tr.id} className="tx-row">
                  <span className="tx-icon" aria-hidden>
                    ⇄
                  </span>
                  <button
                    type="button"
                    className="tx-main"
                    onClick={() => {
                      setEditing(tr);
                    }}
                  >
                    <span className="tx-title">
                      {accountById.get(tr.fromAccountId)?.name ?? '?'} →{' '}
                      {accountById.get(tr.toAccountId)?.name ?? '?'}
                    </span>
                    <span className="muted small">
                      {[
                        fmtDate(tr.localDate, locale, {
                          weekday: 'short',
                          day: 'numeric',
                          month: 'long',
                        }),
                        cross && tr.fxRate ? rateText(tr) : null,
                        tr.note,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                  <span className="tx-amount">
                    {fmtMoney(tr.fromAmount, locale)}
                    {cross && (
                      <span className="muted small"> → {fmtMoney(tr.toAmount, locale)}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    className="icon"
                    aria-label={t('common.delete')}
                    onClick={() => {
                      remove.mutate(tr.id);
                    }}
                  >
                    🗑
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Modal
        open={Boolean(editing && accounts.data)}
        onOpenChange={(o) => {
          if (!o) setEditing(null);
        }}
        title={t('transfers.new')}
        hideTitle
      >
        {editing && accounts.data && (
          <>
            <TransferForm
              household={household}
              accounts={accounts.data}
              {...(editing === 'new'
                ? accountId
                  ? { fromAccountId: accountId }
                  : {}
                : { transfer: editing })}
              onCancel={() => {
                setEditing(null);
              }}
              onSaved={(tr, kind) => {
                setEditing(null);
                void invalidateMoney(queryClient, household.id);
                toast.show(t(kind === 'created' ? 'transfers.created' : 'transfers.updated'), {
                  label: t('toast.undo'),
                  run: undo(tr.id),
                });
              }}
            />
          </>
        )}
      </Modal>
    </div>
  );
}
