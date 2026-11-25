import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { AiLimitSettings } from '../components/AiLimitSettings';
import { EmailConfirmDialog, type EmailConfirmRequest } from '../components/EmailConfirmDialog';
import { ErrorBanner, Field } from '../components/Field';
import { TelegramSettings } from '../components/TelegramSettings';
import { useToast } from '../components/Toast';
import { useAuth } from '../lib/auth';
import { errorMessage, useI18n } from '../i18n';
import { householdsKey, useHousehold, useHouseholds } from '../lib/household';
import { keys } from '../lib/queries';
import { useServices } from '../lib/services';
import { PageHeader } from '../components/ui/primitives';

export function SettingsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const isOwner = household.role === 'owner';
  const [confirm, setConfirm] = useState<EmailConfirmRequest | null>(null);
  const [name, setName] = useState(household.name);
  const [monthStartDay, setMonthStartDay] = useState(String(household.settings.monthStartDay));
  const [timeZone, setTimeZone] = useState<string>(household.settings.timeZone);
  const [invite, setInvite] = useState<{ link: string; expiresAt: string } | null>(null);

  const members = useQuery({
    queryKey: keys.members(household.id),
    queryFn: () => services.households.members(household.id),
  });
  const me = (members.data ?? []).find((m) => m.userId === user?.id);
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
  const restore = useMutation({
    mutationFn: async (id: string) => {
      await services.households.restore(id);
      await services.households.switchTo(id);
    },
    onSuccess: () => queryClient.invalidateQueries(),
  });

  return (
    <div className="page">
      <PageHeader title={t('settings.title')} subtitle={t('settings.subtitle')} />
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
          <h2 id="settings-members">{t('settings.members')}</h2>
          <ul className="members" aria-labelledby="settings-members">
            {(members.data ?? []).map((m) => (
              <li key={m.userId}>
                {m.displayName}
                {m.userId === user?.id && (
                  <span className="muted"> ({t('settings.you')})</span>
                )}{' '}
                <span className="badge">
                  {t(m.role === 'owner' ? 'settings.owner' : 'settings.member')}
                </span>
                {(isOwner && m.userId !== user?.id) || m.userId === user?.id ? (
                  <button
                    type="button"
                    className="link danger"
                    onClick={() => {
                      setConfirm({
                        action: 'remove_member',
                        householdId: household.id,
                        targets: [m.userId],
                      });
                    }}
                  >
                    {t(m.userId === user?.id ? 'settings.removeSelf' : 'settings.removeMember')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {me && <MyNameForm key={me.displayName} current={me.displayName} />}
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
                  setConfirm({
                    action: 'delete_household',
                    householdId: household.id,
                    targets: [household.id],
                  });
                }}
              >
                {t('settings.delete')}
              </button>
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
      {confirm && (
        <EmailConfirmDialog
          key={`${confirm.action}:${confirm.targets.join(',')}`}
          request={confirm}
          onClose={() => {
            setConfirm(null);
          }}
          onConfirmed={() => {
            const action = confirm.action;
            setConfirm(null);
            if (action === 'delete_household') {
              void Promise.resolve(navigate('/')).then(() =>
                queryClient.invalidateQueries({ queryKey: householdsKey }),
              );
              return;
            }
            void queryClient.invalidateQueries({ queryKey: keys.members(household.id) });
            void queryClient.invalidateQueries({ queryKey: householdsKey });
          }}
        />
      )}
    </div>
  );
}

/** Моє імʼя в цьому бюджеті — так мене бачать інші учасники (у списку, фільтрах, аналітиці). */
function MyNameForm({ current }: { current: string }) {
  const { t } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState(current);
  const rename = useMutation({
    mutationFn: () => services.households.setMyDisplayName(household.id, value),
    onSuccess: async () => {
      toast.show(t('settings.saved'));
      await queryClient.invalidateQueries({ queryKey: keys.members(household.id) });
    },
  });
  return (
    <form
      className="my-name"
      onSubmit={(e: SyntheticEvent) => {
        e.preventDefault();
        rename.mutate();
      }}
    >
      <Field label={t('settings.myName')} hint={t('onboarding.displayNameHint')}>
        <input
          value={value}
          maxLength={64}
          onChange={(e) => {
            setValue(e.target.value);
          }}
        />
      </Field>
      <ErrorBanner message={rename.error ? errorMessage(t, rename.error) : null} />
      <button
        type="submit"
        disabled={rename.isPending || value.trim() === '' || value.trim() === current}
      >
        {t('settings.myNameSave')}
      </button>
    </form>
  );
}
