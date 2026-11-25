import {
  type AccountWithBalance,
  type Household,
  type Transfer,
  DomainError,
  ValidationError,
  today,
} from '@crab/core';
import { type SyntheticEvent, useState } from 'react';
import { errorMessage, useI18n } from '../i18n';
import { moneyInputValue } from '../lib/format';
import { invertRate, rateUnit } from '../lib/rate';
import { useServices } from '../lib/services';
import { ErrorBanner, Field } from './Field';

interface Props {
  household: Household;
  accounts: readonly AccountWithBalance[];
  transfer?: Transfer;
  /** Рахунок-джерело для нового переказу (кнопка «Переказ» біля рахунку). */
  fromAccountId?: string;
  onSaved: (transfer: Transfer, kind: 'created' | 'updated') => void;
  onCancel: () => void;
}

const FIELDS = [
  'amount',
  'receivedAmount',
  'fxRate',
  'fromAccountId',
  'toAccountId',
  'localDate',
  'note',
];

/** Переказ між рахунками. Між валютами — сума зарахування або курс (інакше курс НБУ на дату). */
export function TransferForm({
  household,
  accounts,
  transfer,
  fromAccountId,
  onSaved,
  onCancel,
}: Props) {
  const { t } = useI18n();
  const services = useServices();
  const initialFrom = transfer?.fromAccountId ?? fromAccountId ?? accounts[0]?.id ?? '';
  const [fromId, setFromId] = useState(initialFrom);
  const [toId, setToId] = useState(
    transfer?.toAccountId ?? accounts.find((a) => a.id !== initialFrom)?.id ?? '',
  );
  const initialAmount = transfer ? moneyInputValue(transfer.fromAmount) : '';
  // Суму зарахування підставляємо лише для ручного курсу; курс НБУ БД перерахує сама.
  const initialReceived =
    transfer?.fxRateSource === 'manual' ? moneyInputValue(transfer.toAmount) : '';
  const [amount, setAmount] = useState(initialAmount);
  const [received, setReceived] = useState(initialReceived);
  const [fxRate, setFxRate] = useState('');
  const [date, setDate] = useState<string>(
    transfer?.localDate ?? today(household.settings.timeZone),
  );
  const [note, setNote] = useState(transfer?.note ?? '');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  const crossCurrency = from !== undefined && to !== undefined && from.currency !== to.currency;
  const units = crossCurrency
    ? rateUnit(from.currency, to.currency, household.settings.baseCurrency)
    : null;
  const fieldError = (field: string) =>
    error instanceof ValidationError && error.field === field ? errorMessage(t, error) : null;
  const fxMissing = error instanceof DomainError && error.code === 'FX_RATE_MISSING';
  const generalError =
    error && !(error instanceof ValidationError && FIELDS.includes(error.field)) && !fxMissing
      ? errorMessage(t, error)
      : null;
  const title = transfer ? t('transfers.edit') : t('transfers.new');

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const pricing = crossCurrency
        ? {
            ...(received.trim() &&
            (!transfer || received !== initialReceived || amount !== initialAmount)
              ? { receivedAmount: received }
              : {}),
            // у формі курс «quote за 1 unit»; ядру потрібен «to за 1 from»
            ...(fxRate.trim()
              ? { fxRate: units?.inverted ? invertRate(fxRate) : fxRate.trim() }
              : {}),
          }
        : {};
      const common = { fromAccountId: fromId, toAccountId: toId, amount, note, ...pricing };
      if (transfer) {
        // Незмінену дату не надсилаємо — точний час переказу лишається.
        const patch = date === transfer.localDate ? common : { ...common, localDate: date };
        onSaved(await services.transfers.update(transfer.id, patch), 'updated');
      } else {
        onSaved(
          await services.transfers.create({
            householdId: household.id,
            ...common,
            localDate: date,
          }),
          'created',
        );
      }
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const accountOptions = accounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name} · {a.currency}
    </option>
  ));

  return (
    <form className="tx-form" onSubmit={(e) => void submit(e)} aria-label={title}>
      <h2>{title}</h2>
      <div className="row">
        <Field label={t('transfers.from')} error={fieldError('fromAccountId')}>
          <select
            value={fromId}
            onChange={(e) => {
              setFromId(e.target.value);
            }}
          >
            {accountOptions}
          </select>
        </Field>
        <Field label={t('transfers.to')} error={fieldError('toAccountId')}>
          <select
            value={toId}
            onChange={(e) => {
              setToId(e.target.value);
            }}
          >
            {accountOptions}
          </select>
        </Field>
      </div>
      <div className="row">
        <Field
          label={from ? t('transfers.amountIn', { currency: from.currency }) : t('tx.amount')}
          error={fieldError('amount')}
        >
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
      {crossCurrency && (
        <>
          <div className="row">
            <Field
              label={t('transfers.received', { currency: to.currency })}
              error={fieldError('receivedAmount')}
            >
              <input
                inputMode="decimal"
                value={received}
                placeholder="0,00"
                onChange={(e) => {
                  setReceived(e.target.value);
                }}
              />
            </Field>
            <Field
              label={t('transfers.rate', { unit: units?.unit ?? '', quote: units?.quote ?? '' })}
              error={fieldError('fxRate')}
            >
              <input
                inputMode="decimal"
                value={fxRate}
                placeholder={t('transfers.ratePlaceholder')}
                onChange={(e) => {
                  setFxRate(e.target.value);
                }}
              />
            </Field>
          </div>
          <p className={fxMissing ? 'field-error' : 'field-hint'}>
            {fxMissing ? t('transfers.fxMissing') : t('transfers.crossHint')}
          </p>
        </>
      )}
      <Field label={t('tx.note')} error={fieldError('note')}>
        <input
          value={note}
          maxLength={500}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </Field>
      <ErrorBanner message={generalError} />
      <div className="actions">
        <button type="button" onClick={onCancel}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="primary" disabled={busy || accounts.length < 2}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
