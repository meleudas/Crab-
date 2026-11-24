import {
  type AccountWithBalance,
  type Category,
  type Household,
  type Transaction,
  type TransactionType,
  DomainError,
  ValidationError,
  buildCategoryTree,
  today,
} from '@crab/core';
import { type SyntheticEvent, useState } from 'react';
import { errorMessage, useI18n } from '../i18n';
import { moneyInputValue } from '../lib/format';
import { useServices } from '../lib/services';
import { ErrorBanner, Field } from './Field';

interface Props {
  household: Household;
  accounts: readonly AccountWithBalance[];
  categories: readonly Category[];
  transaction?: Transaction;
  onSaved: (tx: Transaction, kind: 'created' | 'updated') => void;
  onCancel: () => void;
}

export function TransactionForm({
  household,
  accounts,
  categories,
  transaction,
  onSaved,
  onCancel,
}: Props) {
  const { t } = useI18n();
  const services = useServices();
  const [type, setType] = useState<TransactionType>(transaction?.type ?? 'expense');
  const [amount, setAmount] = useState(transaction ? moneyInputValue(transaction.amount) : '');
  const [accountId, setAccountId] = useState(transaction?.accountId ?? accounts[0]?.id ?? '');
  const [categoryId, setCategoryId] = useState(transaction?.categoryId ?? '');
  const [date, setDate] = useState<string>(
    transaction?.localDate ?? today(household.settings.timeZone),
  );
  const [merchant, setMerchant] = useState(transaction?.merchant ?? '');
  const [note, setNote] = useState(transaction?.note ?? '');
  const [isShared, setIsShared] = useState(transaction?.isShared ?? true);
  const [fxRate, setFxRate] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const account = accounts.find((a) => a.id === accountId);
  const foreign = account !== undefined && account.currency !== household.settings.baseCurrency;
  const tree = buildCategoryTree(categories, { kind: type });
  const fieldError = (field: string) =>
    error instanceof ValidationError && error.field === field ? errorMessage(t, error) : null;
  const fxMissing = error instanceof DomainError && error.code === 'FX_RATE_MISSING';
  const generalError =
    error &&
    !(
      error instanceof ValidationError &&
      ['amount', 'categoryId', 'localDate', 'merchant', 'note', 'fxRate'].includes(error.field)
    ) &&
    !fxMissing
      ? errorMessage(t, error)
      : null;

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const common = {
        accountId,
        type,
        amount,
        localDate: date,
        categoryId: categoryId || null,
        merchant,
        note,
        isShared,
        ...(foreign && fxRate.trim() ? { fxRate: fxRate.trim().replace(',', '.') } : {}),
      };
      if (transaction) {
        // Незмінену дату не надсилаємо, інакше точний час операції зсунувся б на 12:00.
        const { localDate, ...rest } = common;
        const patch = localDate === transaction.localDate ? rest : { ...rest, localDate };
        onSaved(await services.transactions.update(transaction.id, patch), 'updated');
      } else {
        onSaved(
          await services.transactions.create({ householdId: household.id, ...common }),
          'created',
        );
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="tx-form"
      onSubmit={(e) => void submit(e)}
      aria-label={transaction ? t('tx.edit') : t('tx.new')}
    >
      <h2>{transaction ? t('tx.edit') : t('tx.new')}</h2>
      <div className="segmented" role="radiogroup" aria-label={t('tx.type')}>
        {(['expense', 'income'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={type === k}
            className={type === k ? `active ${k}` : k}
            onClick={() => {
              setType(k);
              setCategoryId('');
            }}
          >
            {t(k === 'expense' ? 'tx.expense' : 'tx.income')}
          </button>
        ))}
      </div>
      <div className="row">
        <Field label={t('tx.amount')} error={fieldError('amount')}>
          <input
            inputMode="decimal"
            autoFocus
            value={amount}
            placeholder="0,00"
            onChange={(e) => {
              setAmount(e.target.value);
            }}
          />
        </Field>
        <Field label={t('tx.account')} error={fieldError('accountId')}>
          <select
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
            }}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.currency}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {foreign && (
        <Field
          label={t('tx.fxRate', {
            currency: account.currency,
            base: household.settings.baseCurrency,
          })}
          error={fieldError('fxRate') ?? (fxMissing ? t('tx.fxRateHint') : null)}
        >
          <input
            inputMode="decimal"
            value={fxRate}
            placeholder="41,25"
            onChange={(e) => {
              setFxRate(e.target.value);
            }}
          />
        </Field>
      )}
      <div className="row">
        <Field label={t('tx.category')} error={fieldError('categoryId')}>
          <select
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
            }}
          >
            <option value="">{t('common.none')}</option>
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
        <Field label={t('tx.date')} error={fieldError('localDate')}>
          <input
            type="date"
            required
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
            }}
          />
        </Field>
      </div>
      <Field label={t('tx.merchant')} error={fieldError('merchant')}>
        <input
          value={merchant}
          maxLength={200}
          onChange={(e) => {
            setMerchant(e.target.value);
          }}
        />
      </Field>
      <Field label={t('tx.note')} error={fieldError('note')}>
        <input
          value={note}
          maxLength={500}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </Field>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={isShared}
          onChange={(e) => {
            setIsShared(e.target.checked);
          }}
        />
        {t('tx.shared')}
      </label>
      <ErrorBanner message={generalError} />
      <div className="actions">
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="primary" disabled={busy}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
