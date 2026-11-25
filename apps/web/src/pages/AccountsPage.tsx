import {
  ACCOUNT_TYPES,
  type AccountValuation,
  CURRENCIES,
  type CurrencyCode,
  ValidationError,
  money,
} from '@crab/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { EmailConfirmDialog, type EmailConfirmRequest } from '../components/EmailConfirmDialog';
import { ErrorBanner, Field } from '../components/Field';
import { useToast } from '../components/Toast';
import { MonobankSettings } from '../components/MonobankSettings';
import { TransferForm } from '../components/TransferForm';
import { errorMessage, useI18n } from '../i18n';
import { fmtDate, fmtMoney, fmtRate } from '../lib/format';
import { useHousehold } from '../lib/household';
import { invalidateMoney, keys, useAccounts, useNetWorth } from '../lib/queries';
import { useServices } from '../lib/services';
import { Select } from '../components/ui/Select';
import { EmptyState, Modal, PageHeader } from '../components/ui/primitives';
import { Wallet } from 'lucide-react';

export function AccountsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const accounts = useAccounts(household.id);
  const worth = useNetWorth(household.id);
  const [transferFrom, setTransferFrom] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState('card');
  const [currency, setCurrency] = useState<string>(household.settings.baseCurrency);
  const [opening, setOpening] = useState('');

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.accounts(household.id) }),
      queryClient.invalidateQueries({ queryKey: keys.netWorth(household.id) }),
    ]);
  const create = useMutation({
    mutationFn: () =>
      services.accounts.create({
        householdId: household.id,
        name,
        type,
        currency,
        openingBalance: opening,
      }),
    onSuccess: async () => {
      setName('');
      setOpening('');
      await refresh();
    },
  });
  const [confirm, setConfirm] = useState<EmailConfirmRequest | null>(null);
  // Загальний баланс — у базовій валюті: валютні рахунки за курсом НБУ (рахує БД).
  const base = household.settings.baseCurrency;
  const total = worth.data?.total ?? money(0n, base);
  const unvalued = worth.data?.unvalued.length ?? 0;
  const valuationById = new Map<string, AccountValuation>(
    (worth.data?.accounts ?? []).map((a) => [a.id, a]),
  );
  const hasForeign = (accounts.data ?? []).some((a) => a.currency !== base);
  const fieldError = (field: string) =>
    create.error instanceof ValidationError && create.error.field === field
      ? errorMessage(t, create.error)
      : null;

  return (
    <div className="page">
      <PageHeader title={t('accounts.title')} subtitle={t('accounts.subtitle')} />
      <div className="page-head">
        <div className="stat-card wide" aria-label={t('accounts.total', { currency: base })}>
          <span className="muted">{t('accounts.total', { currency: base })}</span>
          <strong>{fmtMoney(total, locale)}</strong>
          {hasForeign && (
            <span className="muted small">
              {unvalued > 0 ? t('accounts.unvalued', { count: unvalued }) : t('accounts.byNbu')}
            </span>
          )}
        </div>
      </div>
      <div className="grid-2">
        <section className="card">
          {(accounts.data ?? []).length === 0 ? (
            <EmptyState icon={<Wallet size={28} />} title={t('accounts.empty')} />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{t('accounts.name')}</th>
                  <th>{t('accounts.type')}</th>
                  <th className="num">{t('accounts.balance')}</th>
                  {hasForeign && (
                    <th className="num">{t('accounts.inBase', { currency: base })}</th>
                  )}
                  <th />
                </tr>
              </thead>
              <tbody>
                {(accounts.data ?? []).map((a) => (
                  <tr key={a.id}>
                    <td>{a.name}</td>
                    <td className="muted">{t(`accountType.${a.type}`)}</td>
                    <td className={a.balance.amount < 0n ? 'num expense' : 'num'}>
                      {fmtMoney(a.balance, locale)}
                    </td>
                    {hasForeign && (
                      <td className="num">
                        <ValuationCell account={valuationById.get(a.id)} base={base} />
                      </td>
                    )}
                    <td className="num actions-cell">
                      <button
                        type="button"
                        className="link"
                        disabled={(accounts.data ?? []).length < 2}
                        onClick={() => {
                          setTransferFrom(a.id);
                        }}
                      >
                        {t('accounts.transfer')}
                      </button>
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setConfirm({
                            action: 'archive_account',
                            householdId: household.id,
                            targets: [a.id],
                          });
                        }}
                      >
                        {t('common.archive')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <form
          className="card"
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <h2>{t('accounts.new')}</h2>
          <Field label={t('accounts.name')} error={fieldError('name')}>
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </Field>
          <div className="row">
            <Field label={t('accounts.type')}>
              <Select
                value={type}
                onChange={setType}
                options={ACCOUNT_TYPES.map((k) => ({ value: k, label: t(`accountType.${k}`) }))}
              />
            </Field>
            <Field label={t('accounts.currency')}>
              <Select
                value={currency}
                onChange={setCurrency}
                options={(Object.keys(CURRENCIES) as CurrencyCode[]).map((c) => ({
                  value: c,
                  label: c,
                }))}
              />
            </Field>
          </div>
          <Field label={t('accounts.opening')} error={fieldError('openingBalance')}>
            <input
              inputMode="decimal"
              value={opening}
              placeholder="0"
              onChange={(e) => {
                setOpening(e.target.value);
              }}
            />
          </Field>
          <ErrorBanner
            message={
              create.error && !(create.error instanceof ValidationError)
                ? errorMessage(t, create.error)
                : null
            }
          />
          <button type="submit" className="primary" disabled={create.isPending}>
            {t('common.add')}
          </button>
        </form>
      </div>
      <MonobankSettings />
      {confirm && (
        <EmailConfirmDialog
          key={`${confirm.action}:${confirm.targets.join(',')}`}
          request={confirm}
          onClose={() => {
            setConfirm(null);
          }}
          onConfirmed={() => {
            setConfirm(null);
            void refresh();
          }}
        />
      )}
      <Modal
        open={Boolean(transferFrom && accounts.data)}
        onOpenChange={(o) => {
          if (!o) setTransferFrom(null);
        }}
        title={t('transfers.new')}
        hideTitle
      >
        {transferFrom && accounts.data && (
          <>
            <TransferForm
              household={household}
              accounts={accounts.data}
              fromAccountId={transferFrom}
              onCancel={() => {
                setTransferFrom(null);
              }}
              onSaved={(tr) => {
                setTransferFrom(null);
                void invalidateMoney(queryClient, household.id);
                toast.show(t('transfers.created'), {
                  label: t('toast.undo'),
                  run: async () => {
                    await services.transfers.undo(tr.id);
                    await invalidateMoney(queryClient, household.id);
                  },
                });
              }}
            />
          </>
        )}
      </Modal>
    </div>
  );
}

function ValuationCell({
  account,
  base,
}: {
  account: AccountValuation | undefined;
  base: CurrencyCode;
}) {
  const { t, locale } = useI18n();
  if (!account) return null;
  if (account.currency === base)
    return <span className="muted">{fmtMoney(account.balance, locale)}</span>;
  if (!account.baseBalance || !account.valuationRate) {
    return <span className="badge warn">{t('accounts.noRate')}</span>;
  }
  const r = account.valuationRate;
  return (
    <span>
      ≈ {fmtMoney(account.baseBalance, locale)}
      <span className="muted small block">
        {t(r.source === 'nbu' ? 'accounts.rateNbu' : 'accounts.rateManual', {
          rate: fmtRate(r.rate, locale),
          date: fmtDate(r.date, locale, { day: 'numeric', month: 'short' }),
        })}
      </span>
    </span>
  );
}
