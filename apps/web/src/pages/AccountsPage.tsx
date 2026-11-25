import { ACCOUNT_TYPES, CURRENCIES, type CurrencyCode, ValidationError, money } from '@crab/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { ErrorBanner, Field } from '../components/Field';
import { errorMessage, useI18n } from '../i18n';
import { fmtMoney } from '../lib/format';
import { useHousehold } from '../lib/household';
import { keys, useAccounts } from '../lib/queries';
import { useServices } from '../lib/services';

export function AccountsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const accounts = useAccounts(household.id);
  const [name, setName] = useState('');
  const [type, setType] = useState('card');
  const [currency, setCurrency] = useState<string>(household.settings.baseCurrency);
  const [opening, setOpening] = useState('');

  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.accounts(household.id) });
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
  const archive = useMutation({
    mutationFn: (id: string) => {
      const acc = accounts.data?.find((a) => a.id === id);
      if (!acc) throw new Error('not found');
      return services.accounts.archive(acc);
    },
    onSuccess: refresh,
  });

  // Підсумок лише по рахунках у базовій валюті: перерахунок інших — справа БД/курсів (фаза 3).
  const base = household.settings.baseCurrency;
  const total = (accounts.data ?? [])
    .filter((a) => a.currency === base)
    .reduce((acc, a) => acc + a.balance.amount, 0n);
  const fieldError = (field: string) =>
    create.error instanceof ValidationError && create.error.field === field
      ? errorMessage(t, create.error)
      : null;

  return (
    <div className="page">
      <div className="page-head">
        <h1>{t('accounts.title')}</h1>
        <div className="stat inline">
          <span className="muted">{t('accounts.total', { currency: base })}</span>
          <strong>{fmtMoney(money(total, base), locale)}</strong>
        </div>
      </div>
      <div className="grid-2">
        <section className="card">
          {(accounts.data ?? []).length === 0 ? (
            <p className="empty">{t('accounts.empty')}</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>{t('accounts.name')}</th>
                  <th>{t('accounts.type')}</th>
                  <th className="num">{t('accounts.balance')}</th>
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
                    <td className="num">
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          archive.mutate(a.id);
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
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value);
                }}
              >
                {ACCOUNT_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {t(`accountType.${k}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('accounts.currency')}>
              <select
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value);
                }}
              >
                {(Object.keys(CURRENCIES) as CurrencyCode[]).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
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
    </div>
  );
}
