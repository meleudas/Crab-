import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useI18n } from '../i18n';
import { useHousehold } from '../lib/household';
import { useAccounts, useCategories } from '../lib/queries';
import { useServices } from '../lib/services';
import { ErrorBanner, Field } from './Field';
import { Select } from './ui/Select';

export const telegramKey = ['telegram'] as const;
const settingsKey = (hid: string) => ['memberSettings', hid] as const;
const rulesKey = (hid: string) => ['categoryRules', hid] as const;

/** Розділ «Telegram-бот» у налаштуваннях: привʼязка deep-link і рахунок бота за замовчуванням. */
export function TelegramSettings({ botUsername }: { botUsername: string | undefined }) {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const accounts = useAccounts(household.id);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const tag = locale === 'uk' ? 'uk-UA' : 'en-GB';

  const current = useQuery({ queryKey: telegramKey, queryFn: () => services.telegram.current() });
  const settings = useQuery({
    queryKey: settingsKey(household.id),
    queryFn: () => services.households.settings(household.id),
  });
  const create = useMutation({
    mutationFn: () => services.telegram.createLink(household.id, botUsername ?? ''),
    onSuccess: ({ url, expiresAt }) => {
      setLink({ url, expiresAt });
    },
  });
  const unlink = useMutation({
    mutationFn: (id: string) => services.telegram.unlink(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: telegramKey }),
  });
  const setDefault = useMutation({
    mutationFn: (accountId: string | null) =>
      services.households.setDefaultAccount(household.id, accountId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKey(household.id) }),
  });

  const setPrefs = useMutation({
    mutationFn: (prefs: { budget?: boolean; recurring?: boolean; digest?: boolean }) =>
      services.households.setNotificationPrefs(household.id, prefs),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsKey(household.id) }),
  });

  const linked = current.data;
  const active = (accounts.data ?? []).filter((a) => !a.archived && a.isActive);
  const error = create.error ?? unlink.error ?? setDefault.error ?? setPrefs.error;

  return (
    <section className="card" id="telegram" aria-label={t('telegram.title')}>
      <h2>{t('telegram.title')}</h2>
      {linked ? (
        <p>
          {t('telegram.linked', {
            who: linked.username ? `@${linked.username}` : 'Telegram',
            date: new Date(linked.linkedAt).toLocaleDateString(tag),
          })}{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              if (window.confirm(t('telegram.unlinkConfirm'))) unlink.mutate(linked.id);
            }}
          >
            {t('telegram.unlink')}
          </button>
        </p>
      ) : (
        <p className="muted">{t('telegram.notLinked')}</p>
      )}
      {botUsername ? (
        <>
          <button
            type="button"
            onClick={() => {
              create.mutate();
            }}
            disabled={create.isPending}
          >
            {linked ? t('telegram.relink') : t('telegram.link')}
          </button>
          {link && (
            <p className="invite">
              {t('telegram.linkHint', {
                time: new Date(link.expiresAt).toLocaleTimeString(tag, {
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              })}{' '}
              <a href={link.url} target="_blank" rel="noreferrer">
                {t('telegram.open')}
              </a>
              <code>{link.url}</code>
            </p>
          )}
        </>
      ) : (
        <p className="muted small">{t('telegram.notConfigured')}</p>
      )}
      <Field label={t('telegram.defaultAccount')}>
        <Select
          value={settings.data?.defaultAccountId ?? ''}
          disabled={!settings.data}
          onChange={(v) => {
            setDefault.mutate(v === '' ? null : v);
          }}
          options={[
            { value: '', label: t('telegram.firstAccount') },
            ...active.map((a) => ({
              value: a.id,
              label: a.name,
              hint: a.currency === household.settings.baseCurrency ? undefined : a.currency,
            })),
          ]}
        />
      </Field>
      <p className="muted small">{t('telegram.defaultAccountHint')}</p>
      <PrefToggle
        checked={settings.data?.budgetAlerts ?? true}
        disabled={!settings.data || setPrefs.isPending}
        label={t('telegram.budgetAlerts')}
        hint={t('telegram.budgetAlertsHint')}
        onChange={(v) => {
          setPrefs.mutate({ budget: v });
        }}
      />
      <PrefToggle
        checked={settings.data?.recurringReminders ?? true}
        disabled={!settings.data || setPrefs.isPending}
        label={t('telegram.recurringReminders')}
        hint={t('telegram.recurringRemindersHint')}
        onChange={(v) => {
          setPrefs.mutate({ recurring: v });
        }}
      />
      <PrefToggle
        checked={settings.data?.weeklyDigest ?? true}
        disabled={!settings.data || setPrefs.isPending}
        label={t('telegram.weeklyDigest')}
        hint={t('telegram.weeklyDigestHint')}
        onChange={(v) => {
          setPrefs.mutate({ digest: v });
        }}
      />
      <ErrorBanner message={error ? errorMessage(t, error) : null} />
      <CategoryRules />
    </section>
  );
}

function PrefToggle(props: {
  checked: boolean;
  disabled: boolean;
  label: string;
  hint: string;
  onChange: (value: boolean) => void;
}) {
  return (
    <>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={props.checked}
          disabled={props.disabled}
          onChange={(e) => {
            props.onChange(e.target.checked);
          }}
        />{' '}
        {props.label}
      </label>
      <p className="muted small">{props.hint}</p>
    </>
  );
}

/** Мої правила «слово → категорія» (навчання бота на виправленнях, фаза 5). */
function CategoryRules() {
  const { t } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const categories = useCategories(household.id);
  const rules = useQuery({
    queryKey: rulesKey(household.id),
    queryFn: () => services.categories.rules(household.id),
  });
  const remove = useMutation({
    mutationFn: (id: string) => services.categories.deleteRule(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: rulesKey(household.id) }),
  });
  const byId = new Map((categories.data ?? []).map((c) => [c.id, c]));
  const label = (id: string) => {
    const c = byId.get(id);
    if (!c) return '—';
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    return parent ? `${parent.name} › ${c.name}` : c.name;
  };
  const list = rules.data ?? [];
  return (
    <div className="rules" aria-label={t('telegram.rules')}>
      <h3>{t('telegram.rules')}</h3>
      <p className="muted small">{t('telegram.rulesHint')}</p>
      {list.length === 0 ? (
        <p className="muted">{t('telegram.rulesEmpty')}</p>
      ) : (
        <ul className="rule-list">
          {list.map((r) => (
            <li key={r.id}>
              <span>
                «{r.pattern}» → <strong>{label(r.categoryId)}</strong>
              </span>
              <span className="muted small">{t('telegram.ruleUsed', { count: r.hits })}</span>
              <button
                type="button"
                className="link"
                aria-label={`${t('telegram.ruleDelete')} «${r.pattern}»`}
                disabled={remove.isPending}
                onClick={() => {
                  remove.mutate(r.id);
                }}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorBanner message={remove.error ? errorMessage(t, remove.error) : null} />
    </div>
  );
}
