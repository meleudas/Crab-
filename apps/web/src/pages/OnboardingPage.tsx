import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { ErrorBanner, Field } from '../components/Field';
import { errorMessage, useI18n } from '../i18n';
import { useHouseholds } from '../lib/household';
import { useServices } from '../lib/services';

/** Токен із вставленого посилання `…/invite/<token>` або сирого коду. */
export function extractInviteToken(input: string): string {
  const match = /invite\/([0-9a-f]+)/i.exec(input);
  return (match?.[1] ?? input).trim();
}

export function OnboardingPage() {
  const { t, locale } = useI18n();
  const services = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [token, setToken] = useState('');
  const deleted = (useHouseholds().data ?? []).filter((h) => h.deletedAt !== null);

  const done = async () => {
    await queryClient.invalidateQueries();
    await navigate('/transactions');
  };
  const create = useMutation({
    mutationFn: () => services.households.create({ name, displayName, locale }),
    onSuccess: done,
  });
  const restore = useMutation({
    mutationFn: async (id: string) => {
      await services.households.restore(id);
      await services.households.switchTo(id);
    },
    onSuccess: done,
  });
  const join = useMutation({
    mutationFn: () => services.households.acceptInvite(extractInviteToken(token), displayName),
    onSuccess: done,
  });

  return (
    <div className="centered">
      <div className="card narrow">
        <h1>{t('onboarding.title')}</h1>
        <Field label={t('onboarding.displayName')}>
          <input
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
            }}
            autoComplete="given-name"
          />
        </Field>
        <form
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <h2>{t('onboarding.create')}</h2>
          <Field label={t('onboarding.householdName')}>
            <input
              value={name}
              placeholder={t('onboarding.householdNamePlaceholder')}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </Field>
          <ErrorBanner message={create.error ? errorMessage(t, create.error) : null} />
          <button type="submit" className="primary" disabled={create.isPending}>
            {t('onboarding.createAction')}
          </button>
        </form>
        <hr />
        <form
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            join.mutate();
          }}
        >
          <h2>{t('onboarding.join')}</h2>
          <Field label={t('onboarding.token')}>
            <input
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
              }}
            />
          </Field>
          <ErrorBanner message={join.error ? errorMessage(t, join.error) : null} />
          <button type="submit" disabled={join.isPending}>
            {t('onboarding.joinAction')}
          </button>
        </form>
        {deleted.length > 0 && (
          <>
            <hr />
            <h2>{t('settings.deleted')}</h2>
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
            <ErrorBanner message={restore.error ? errorMessage(t, restore.error) : null} />
          </>
        )}
      </div>
    </div>
  );
}

export function InvitePage({ token }: { token: string }) {
  const { t } = useI18n();
  const services = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [displayName, setDisplayName] = useState('');
  const accept = useMutation({
    mutationFn: () => services.households.acceptInvite(token, displayName),
    onSuccess: async (householdId) => {
      await services.households.switchTo(householdId);
      await queryClient.invalidateQueries();
      await navigate('/transactions');
    },
  });
  return (
    <div className="centered">
      <form
        className="card narrow"
        onSubmit={(e) => {
          e.preventDefault();
          accept.mutate();
        }}
      >
        <h1>{t('invite.title')}</h1>
        <Field label={t('onboarding.displayName')}>
          <input
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
            }}
          />
        </Field>
        <ErrorBanner message={accept.error ? errorMessage(t, accept.error) : null} />
        <button type="submit" className="primary" disabled={accept.isPending}>
          {t('invite.accept')}
        </button>
      </form>
    </div>
  );
}
