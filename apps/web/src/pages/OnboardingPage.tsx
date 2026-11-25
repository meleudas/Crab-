import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ErrorBanner, Field } from '../components/Field';
import { errorMessage, useI18n } from '../i18n';
import type { MessageKey } from '../i18n/uk';
import { useHouseholds } from '../lib/household';
import { useServices } from '../lib/services';

/** Токен із вставленого посилання `…/invite/<token>` або сирого коду. */
export function extractInviteToken(input: string): string {
  const match = /invite\/([0-9a-f]+)/i.exec(input);
  return (match?.[1] ?? input).trim();
}

const STEPS: { title: MessageKey; text: MessageKey }[] = [
  { title: 'onboarding.step1', text: 'onboarding.step1Text' },
  { title: 'onboarding.step2', text: 'onboarding.step2Text' },
  { title: 'onboarding.step3', text: 'onboarding.step3Text' },
  { title: 'onboarding.step4', text: 'onboarding.step4Text' },
  { title: 'onboarding.step5', text: 'onboarding.step5Text' },
];

/** Перший запуск: створити спільний бюджет або приєднатися за запрошенням; план кроків поруч. */
export function OnboardingPage() {
  const { t, locale } = useI18n();
  const services = useServices();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'create' | 'join'>(params.get('join') ? 'join' : 'create');
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [token, setToken] = useState('');
  const all = useHouseholds().data ?? [];
  const deleted = all.filter((h) => h.deletedAt !== null);
  const hasActive = all.some((h) => h.deletedAt === null);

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

  const nameField = (
    <Field label={t('onboarding.displayName')} hint={t('onboarding.displayNameHint')}>
      <input
        value={displayName}
        onChange={(e) => {
          setDisplayName(e.target.value);
        }}
        autoComplete="given-name"
      />
    </Field>
  );

  return (
    <div className="onboarding">
      <header className="onboarding-top">
        <Link to="/transactions" className="brand">
          <span className="logo" aria-hidden>
            🦀
          </span>
          <span className="brand-name">{t('app.name')}</span>
        </Link>
        {hasActive && (
          <Link to="/transactions" className="button ghost sm">
            {t('onboarding.back')}
          </Link>
        )}
      </header>
      <div className="onboarding-grid">
        <section className="onboarding-intro">
          <p className="eyebrow">{t('onboarding.eyebrow')}</p>
          <h1>{t('onboarding.title')}</h1>
          <p className="lead">{t('onboarding.lead')}</p>
          <ol className="onboarding-steps">
            {STEPS.map((s, i) => (
              <li key={s.title} className={i === 0 ? 'current' : ''}>
                <span className="step-mark" aria-hidden>
                  {i + 1}
                </span>
                <div>
                  <strong>{t(s.title)}</strong>
                  <span className="muted small">{t(s.text)}</span>
                </div>
              </li>
            ))}
          </ol>
        </section>
        <section className="card onboarding-card">
          <div className="segmented full" role="tablist" aria-label={t('onboarding.title')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'create'}
              className={tab === 'create' ? 'active' : ''}
              onClick={() => {
                setTab('create');
              }}
            >
              {t('onboarding.create')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'join'}
              className={tab === 'join' ? 'active' : ''}
              onClick={() => {
                setTab('join');
              }}
            >
              {t('onboarding.join')}
            </button>
          </div>
          {tab === 'create' ? (
            <form
              className="stack-form"
              aria-label={t('onboarding.create')}
              onSubmit={(e: SyntheticEvent) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <p className="muted small">{t('onboarding.createHint')}</p>
              <Field label={t('onboarding.householdName')}>
                <input
                  value={name}
                  placeholder={t('onboarding.householdNamePlaceholder')}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                />
              </Field>
              {nameField}
              <ErrorBanner message={create.error ? errorMessage(t, create.error) : null} />
              <button type="submit" className="primary lg" disabled={create.isPending}>
                {t('onboarding.createAction')}
              </button>
            </form>
          ) : (
            <form
              className="stack-form"
              aria-label={t('onboarding.join')}
              onSubmit={(e: SyntheticEvent) => {
                e.preventDefault();
                join.mutate();
              }}
            >
              <p className="muted small">{t('onboarding.joinHint')}</p>
              <Field label={t('onboarding.token')}>
                <input
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                  }}
                />
              </Field>
              {nameField}
              <ErrorBanner message={join.error ? errorMessage(t, join.error) : null} />
              <button type="submit" className="primary lg" disabled={join.isPending}>
                {t('onboarding.joinAction')}
              </button>
            </form>
          )}
          {deleted.length > 0 && (
            <div className="restore-box">
              <h2>{t('settings.deleted')}</h2>
              <ul className="plain-list">
                {deleted.map((h) => (
                  <li key={h.id}>
                    <span>{h.name}</span>
                    <button
                      type="button"
                      className="sm"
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
            </div>
          )}
        </section>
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
        className="card narrow stack-form"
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
