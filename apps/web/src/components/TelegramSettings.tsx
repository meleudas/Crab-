import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorMessage, useI18n } from '../i18n';
import { useHousehold } from '../lib/household';
import { useAccounts } from '../lib/queries';
import { useServices } from '../lib/services';
import { ErrorBanner, Field } from './Field';

const telegramKey = ['telegram'] as const;
const settingsKey = (hid: string) => ['memberSettings', hid] as const;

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

  const linked = current.data;
  const active = (accounts.data ?? []).filter((a) => !a.archived && a.isActive);
  const error = create.error ?? unlink.error ?? setDefault.error;

  return (
    <section className="card" aria-label={t('telegram.title')}>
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
        <select
          value={settings.data?.defaultAccountId ?? ''}
          disabled={!settings.data}
          onChange={(e) => {
            setDefault.mutate(e.target.value === '' ? null : e.target.value);
          }}
        >
          <option value="">{t('telegram.firstAccount')}</option>
          {active.map((a) => (
            <option key={a.id} value={a.id}>
              {a.currency === household.settings.baseCurrency
                ? a.name
                : `${a.name} (${a.currency})`}
            </option>
          ))}
        </select>
      </Field>
      <p className="muted small">{t('telegram.defaultAccountHint')}</p>
      <ErrorBanner message={error ? errorMessage(t, error) : null} />
    </section>
  );
}
