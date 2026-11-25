import {
  currencyLabelFromIsoNumeric,
  importEtaMinutes,
  importProgress,
  isCurrencyCode,
  money,
} from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Landmark } from 'lucide-react';
import { type SyntheticEvent, useState } from 'react';
import { type MessageKey, type Translate, useI18n } from '../i18n';
import { useAuth } from '../lib/auth';
import {
  BankError,
  type BankAccountView,
  type BankConnectionView,
  type BankDuplicateAction,
  type BankMapping,
  useBankClient,
} from '../lib/bank';
import { fmtMoney } from '../lib/format';
import { useHousehold } from '../lib/household';
import { invalidateMoney, useAccounts } from '../lib/queries';
import { ErrorBanner, Field } from './Field';
import { useToast } from './Toast';
import { Select } from './ui/Select';

export const bankKey = (hid: string) => ['bank', hid] as const;
const dupKey = (hid: string) => ['bankDuplicates', hid] as const;
const DEPTHS = [0, 1, 3, 6, 12] as const;

const KNOWN_HINTS = new Set([
  'bank_token_invalid',
  'bank_rate_limited',
  'bank_unavailable',
  'bank_currency_mismatch',
  'bank_currency_unsupported',
  'bank_account_already_linked',
]);

export function bankErrorMessage(t: Translate, error: unknown): string | null {
  if (!error) return null;
  if (error instanceof BankError && KNOWN_HINTS.has(error.hint))
    return t(`bank.error.${error.hint}` as MessageKey);
  return t('bank.error.generic');
}

function amountText(minor: number | null, currency: string | null, locale: 'uk' | 'en') {
  if (minor === null || !currency || !isCurrencyCode(currency)) return null;
  return fmtMoney(money(BigInt(minor), currency), locale);
}

/** Розділ «Монобанк» на сторінці рахунків: підключення токеном, привʼязка карток, імпорт, дублі. */
export function MonobankSettings() {
  const bank = useBankClient();
  const { t, locale } = useI18n();
  const household = useHousehold();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [token, setToken] = useState('');
  const [editing, setEditing] = useState<string | null>(null);

  const connections = useQuery({
    queryKey: bankKey(household.id),
    queryFn: () => (bank ? bank.list(household.id) : Promise.resolve([])),
    enabled: bank !== null,
    refetchInterval: (q) =>
      (q.state.data ?? []).some((c) =>
        c.jobs.some((j) => j.status === 'queued' || j.status === 'running'),
      )
        ? 15_000
        : false,
  });
  const duplicates = useQuery({
    queryKey: dupKey(household.id),
    queryFn: () => (bank ? bank.duplicates(household.id) : Promise.resolve([])),
    enabled: bank !== null,
  });

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: bankKey(household.id) }),
      queryClient.invalidateQueries({ queryKey: dupKey(household.id) }),
      invalidateMoney(queryClient, household.id),
    ]);
  };

  const connect = useMutation({
    mutationFn: () => {
      if (!bank) throw new BankError('bank_unavailable', null);
      return bank.connect(household.id, token.trim());
    },
    onSuccess: async ({ connectionId }) => {
      setToken('');
      setEditing(connectionId);
      await queryClient.invalidateQueries({ queryKey: bankKey(household.id) });
    },
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => {
      if (!bank) throw new BankError('bank_unavailable', null);
      return bank.disconnect(id);
    },
    onSuccess: async () => {
      toast.show(t('bank.disconnected'));
      setEditing(null);
      await refresh();
    },
  });
  const resolve = useMutation({
    mutationFn: ({ id, action }: { id: string; action: BankDuplicateAction }) => {
      if (!bank) throw new BankError('bank_unavailable', null);
      return bank.resolveDuplicate(id, action);
    },
    onSuccess: refresh,
  });

  if (!bank) return null;
  const list = connections.data ?? [];
  const dups = duplicates.data ?? [];
  const error = connect.error ?? disconnect.error ?? resolve.error;

  return (
    <section className="card" id="monobank" aria-label={t('bank.title')}>
      <h2>
        <Landmark size={18} aria-hidden /> {t('bank.title')}
      </h2>
      <p className="muted">{t('bank.subtitle')}</p>
      <ErrorBanner message={bankErrorMessage(t, error)} />

      {list.map((c) => {
        const canManage = c.userId === user?.id || household.role === 'owner';
        const showSetup = canManage && (c.status === 'pending' || editing === c.id);
        return (
          <div key={c.id} className="bank-connection">
            <ConnectionSummary connection={c} />
            {showSetup ? (
              <BankSetup
                connection={c}
                onDone={async () => {
                  setEditing(null);
                  await refresh();
                }}
                onCancel={
                  c.status === 'pending'
                    ? undefined
                    : () => {
                        setEditing(null);
                      }
                }
              />
            ) : canManage ? (
              <div className="bank-actions">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(c.id);
                  }}
                >
                  {t('bank.configure')}
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={disconnect.isPending}
                  onClick={() => {
                    if (window.confirm(t('bank.disconnectConfirm'))) disconnect.mutate(c.id);
                  }}
                >
                  {t('bank.disconnect')}
                </button>
              </div>
            ) : (
              <p className="muted small">{t('bank.readOnly')}</p>
            )}
          </div>
        );
      })}

      {list.length === 0 && (
        <form
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            connect.mutate();
          }}
        >
          <p>
            {t('bank.connectIntro')}{' '}
            <a href="https://api.monobank.ua/" target="_blank" rel="noreferrer">
              {t('bank.openApi')}
            </a>
          </p>
          <Field label={t('bank.token')} hint={t('bank.tokenHint')}>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
              }}
            />
          </Field>
          <button
            type="submit"
            className="primary"
            disabled={connect.isPending || token.trim().length < 20}
          >
            {connect.isPending ? t('bank.connecting') : t('bank.connect')}
          </button>
        </form>
      )}

      {dups.length > 0 && (
        <div className="bank-duplicates">
          <h3>{t('bank.duplicates', { n: dups.length })}</h3>
          <p className="muted small">{t('bank.duplicatesHint')}</p>
          <ul className="plain-list">
            {dups.map((d) => (
              <li key={d.itemId}>
                <strong>{amountText(Math.abs(d.amountMinor), d.currency, locale)}</strong>{' '}
                <span>
                  {new Date(d.occurredAt).toLocaleDateString(locale === 'uk' ? 'uk-UA' : 'en-GB')}
                </span>
                <span className="block small">
                  {t('bank.dupBank', { desc: d.description ?? '—' })}
                </span>
                <span className="block small muted">
                  {t('bank.dupOther', { desc: d.other?.merchant ?? d.other?.note ?? '—' })}
                </span>
                <span className="bank-actions">
                  <button
                    type="button"
                    className="small"
                    disabled={resolve.isPending}
                    onClick={() => {
                      resolve.mutate({ id: d.itemId, action: 'keep' });
                    }}
                  >
                    {t('bank.keepBoth')}
                  </button>
                  <button
                    type="button"
                    className="small"
                    disabled={resolve.isPending}
                    onClick={() => {
                      resolve.mutate({ id: d.itemId, action: 'drop_other' });
                    }}
                  >
                    {t('bank.dropOther')}
                  </button>
                  <button
                    type="button"
                    className="small"
                    disabled={resolve.isPending}
                    onClick={() => {
                      resolve.mutate({ id: d.itemId, action: 'drop_bank' });
                    }}
                  >
                    {t('bank.dropBank')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function ConnectionSummary({ connection: c }: { connection: BankConnectionView }) {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const accounts = useAccounts(household.id);
  const nameOf = (id: string | null) =>
    (accounts.data ?? []).find((a) => a.id === id)?.name ?? null;
  const active = c.jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  const finished = c.jobs.filter((j) => j.status === 'done');
  const failed = c.jobs.some((j) => j.status === 'error');
  const percent = active.length
    ? Math.round(
        (c.jobs.filter((j) => j.status !== 'cancelled').reduce((s, j) => s + importProgress(j), 0) /
          Math.max(1, c.jobs.filter((j) => j.status !== 'cancelled').length)) *
          100,
      )
    : 100;
  const tag = locale === 'uk' ? 'uk-UA' : 'en-GB';
  return (
    <div>
      <p>
        <strong>{t('bank.connectedAs', { name: c.clientName ?? 'monobank' })}</strong>
        {c.status === 'active' && (
          <span className={`badge ${c.webhookStatus === 'active' ? 'ok' : 'warn'}`}>
            {c.webhookStatus === 'active' ? t('bank.webhookActive') : t('bank.webhookError')}
          </span>
        )}
        {c.lastEventAt && (
          <span className="muted small block">
            {t('bank.lastEvent', {
              time: new Date(c.lastEventAt).toLocaleString(tag, {
                day: 'numeric',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              }),
            })}
          </span>
        )}
      </p>
      {c.status !== 'pending' && (
        <ul className="plain-list small">
          {c.accounts.map((a) => (
            <li key={a.id}>
              {a.title}{' '}
              <span className="muted">
                {a.importEnabled && a.accountId
                  ? `→ ${nameOf(a.accountId) ?? '…'}`
                  : t('bank.notImported')}
                {amountText(a.balanceMinor, a.currency, locale)
                  ? ` · ${t('bank.balance', { amount: amountText(a.balanceMinor, a.currency, locale) ?? '' })}`
                  : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {active.length > 0 && (
        <div className="bank-progress" role="status">
          <div
            className="progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={t('bank.depth')}
          >
            <span style={{ width: `${String(percent)}%` }} />
          </div>
          <span className="small">
            {t('bank.importing', { percent, minutes: Math.max(1, importEtaMinutes(active)) })}
          </span>
        </div>
      )}
      {active.length === 0 && finished.length > 0 && (
        <p className="muted small">
          {t('bank.importDone', { n: finished.reduce((s, j) => s + j.imported, 0) })}
        </p>
      )}
      {failed && <p className="badge warn">{t('bank.importError')}</p>}
    </div>
  );
}

type RowChoice = { mode: 'skip' } | { mode: 'create' } | { mode: 'link'; accountId: string };

function initialChoice(a: BankAccountView): RowChoice {
  if (!a.currency || !isCurrencyCode(a.currency)) return { mode: 'skip' };
  if (a.importEnabled && a.accountId) return { mode: 'link', accountId: a.accountId };
  if (a.accountId === null && !a.importEnabled) return { mode: 'create' };
  return { mode: 'skip' };
}

function BankSetup({
  connection,
  onDone,
  onCancel,
}: {
  connection: BankConnectionView;
  onDone: () => Promise<void>;
  onCancel?: (() => void) | undefined;
}) {
  const bank = useBankClient();
  const { t } = useI18n();
  const household = useHousehold();
  const toast = useToast();
  const accounts = useAccounts(household.id);
  const firstSetup = connection.status === 'pending';
  const [choices, setChoices] = useState<Record<string, RowChoice>>(() =>
    Object.fromEntries(
      connection.accounts.map((a) => [
        a.id,
        firstSetup
          ? initialChoice(a)
          : a.importEnabled && a.accountId
            ? { mode: 'link', accountId: a.accountId }
            : { mode: 'skip' },
      ]),
    ),
  );
  const [months, setMonths] = useState<number>(firstSetup ? 3 : 0);

  const save = useMutation({
    mutationFn: () => {
      if (!bank) throw new BankError('bank_unavailable', null);
      const mappings: BankMapping[] = connection.accounts.map((a) => {
        const c = choices[a.id] ?? { mode: 'skip' };
        return c.mode === 'link'
          ? { bank_account_id: a.id, mode: 'link', account_id: c.accountId }
          : c.mode === 'create'
            ? { bank_account_id: a.id, mode: 'create', name: a.title }
            : { bank_account_id: a.id, mode: 'skip' };
      });
      return bank.configure(connection.id, mappings, months);
    },
    onSuccess: async () => {
      toast.show(t('bank.saved'));
      await onDone();
    },
  });

  const taken = new Set(
    Object.entries(choices)
      .filter(([, c]) => c.mode === 'link')
      .map(([, c]) => (c as { accountId: string }).accountId),
  );
  const own = (accounts.data ?? []).filter((a) => !a.archived);

  return (
    <form
      className="bank-setup"
      onSubmit={(e: SyntheticEvent) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h3>{t('bank.setupTitle')}</h3>
      <p className="muted small">{t('bank.setupHint')}</p>
      {connection.accounts.map((a) => {
        const supported = a.currency !== null && isCurrencyCode(a.currency);
        const choice = choices[a.id] ?? { mode: 'skip' };
        const value = choice.mode === 'link' ? choice.accountId : choice.mode;
        return (
          <Field key={a.id} label={a.title}>
            {supported ? (
              <Select
                aria-label={a.title}
                value={value}
                onChange={(v) => {
                  setChoices((prev) => ({
                    ...prev,
                    [a.id]:
                      v === 'skip' || v === 'create' ? { mode: v } : { mode: 'link', accountId: v },
                  }));
                }}
                options={[
                  { value: 'create', label: t('bank.mode.create', { name: a.title }) },
                  { value: 'skip', label: t('bank.mode.skip') },
                  ...own
                    .filter(
                      (acc) =>
                        acc.currency === a.currency && (!taken.has(acc.id) || value === acc.id),
                    )
                    .map((acc) => ({ value: acc.id, label: acc.name, hint: acc.currency })),
                ]}
              />
            ) : (
              <span className="muted small">
                {t('bank.unsupported', {
                  currency: currencyLabelFromIsoNumeric(a.currencyNumeric),
                })}
              </span>
            )}
          </Field>
        );
      })}
      <Field label={t('bank.depth')} hint={t('bank.depthHint')}>
        <Select
          aria-label={t('bank.depth')}
          value={String(months)}
          onChange={(v) => {
            setMonths(Number(v));
          }}
          options={DEPTHS.map((d) => ({
            value: String(d),
            label: t(`bank.depth.${String(d)}` as MessageKey),
          }))}
        />
      </Field>
      <ErrorBanner message={bankErrorMessage(t, save.error)} />
      <div className="bank-actions">
        <button type="submit" className="primary" disabled={save.isPending}>
          {t('bank.save')}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}
