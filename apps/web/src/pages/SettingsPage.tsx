import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { AiLimitSettings } from '../components/AiLimitSettings';
import { ErrorBanner, Field } from '../components/Field';
import { TelegramSettings } from '../components/TelegramSettings';
import { useToast } from '../components/Toast';
import { errorMessage, useI18n } from '../i18n';
import { householdsKey, useHousehold, useHouseholds } from '../lib/household';
import { keys } from '../lib/queries';
import { useServices } from '../lib/services';

export function SettingsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const isOwner = household.role === 'owner';
  const [name, setName] = useState(household.name);
  const [monthStartDay, setMonthStartDay] = useState(String(household.settings.monthStartDay));
  const [timeZone, setTimeZone] = useState<string>(household.settings.timeZone);
  const [invite, setInvite] = useState<{ link: string; expiresAt: string } | null>(null);

  const members = useQuery({
    queryKey: keys.members(household.id),
    queryFn: () => services.households.members(household.id),
  });
  const households = useHouseholds();
  const deleted = (households.data ?? []).filter((h) => h.deletedAt !== null);

  const save = useMutation({
    mutationFn: () =>
      services.households.updateSettings(household.id, {
        name,
        timeZone,
        monthStartDay: Number(monthStartDay),
      }),
    onSuccess: async () => {
      toast.show(t('settings.saved'));
      await queryClient.invalidateQueries();
    },
  });
  const createInvite = useMutation({
    mutationFn: () => services.households.invite(household.id),
    onSuccess: ({ token, expiresAt }) => {
      setInvite({ link: `${window.location.origin}/invite/${token}`, expiresAt });
    },
  });
  const remove = useMutation({
    mutationFn: () => services.households.remove(household.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: householdsKey });
      await navigate('/');
    },
  });
  const restore = useMutation({
    mutationFn: async (id: string) => {
      await services.households.restore(id);
      await services.households.switchTo(id);
    },
    onSuccess: () => queryClient.invalidateQueries(),
  });

  return (
    <div className="page">
      <h1>{t('settings.title')}</h1>
      <div className="grid-2">
        <form
          className="card"
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {!isOwner && <p className="muted">{t('settings.ownerOnly')}</p>}
          <fieldset disabled={!isOwner}>
            <Field label={t('settings.name')}>
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            <div className="row">
              <Field label={t('settings.monthStartDay')}>
                <input
                  type="number"
                  min={1}
                  max={28}
                  value={monthStartDay}
                  onChange={(e) => {
                    setMonthStartDay(e.target.value);
                  }}
                />
              </Field>
              <Field label={t('settings.baseCurrency')}>
                <input value={household.settings.baseCurrency} disabled />
              </Field>
            </div>
            <Field label={t('settings.timeZone')}>
              <input
                value={timeZone}
                onChange={(e) => {
                  setTimeZone(e.target.value);
                }}
              />
            </Field>
            <ErrorBanner message={save.error ? errorMessage(t, save.error) : null} />
            <button type="submit" className="primary">
              {t('common.save')}
            </button>
          </fieldset>
        </form>

        <section className="card">
          <h2>{t('settings.members')}</h2>
          <ul className="members">
            {(members.data ?? []).map((m) => (
              <li key={m.userId}>
                {m.displayName}{' '}
                <span className="badge">
                  {t(m.role === 'owner' ? 'settings.owner' : 'settings.member')}
                </span>
              </li>
            ))}
          </ul>
          {isOwner && (
            <>
              <button
                type="button"
                onClick={() => {
                  createInvite.mutate();
                }}
              >
                {t('settings.invite')}
              </button>
              {invite && (
                <p className="invite">
                  {t('settings.inviteLink', {
                    date: new Date(invite.expiresAt).toLocaleString(
                      locale === 'uk' ? 'uk-UA' : 'en-GB',
                    ),
                  })}
                  <code>{invite.link}</code>
                </p>
              )}
              <ErrorBanner
                message={createInvite.error ? errorMessage(t, createInvite.error) : null}
              />
            </>
          )}
          {isOwner && (
            <div className="danger">
              <h3>{t('settings.danger')}</h3>
              <button
                type="button"
                className="danger-btn"
                onClick={() => {
                  if (window.confirm(t('settings.deleteConfirm', { name: household.name })))
                    remove.mutate();
                }}
              >
                {t('settings.delete')}
              </button>
              <ErrorBanner message={remove.error ? errorMessage(t, remove.error) : null} />
            </div>
          )}
          {deleted.length > 0 && (
            <div>
              <h3>{t('settings.deleted')}</h3>
              <ul>
                {deleted.map((h) => (
                  <li key={h.id}>
                    {h.name}{' '}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        restore.mutate(h.id);
                      }}
                    >
                      {t('common.restore')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
        <TelegramSettings botUsername={import.meta.env.VITE_TELEGRAM_BOT_USERNAME} />
        <AiLimitSettings />
      </div>
    </div>
  );
}
