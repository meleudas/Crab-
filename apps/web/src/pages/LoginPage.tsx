import { type SyntheticEvent, useState } from 'react';
import { ErrorBanner, Field } from '../components/Field';
import { useI18n } from '../i18n';
import { useAuth } from '../lib/auth';

export function LoginPage() {
  const { t } = useI18n();
  const auth = useAuth();
  const [mode, setMode] = useState<'link' | 'password'>('link');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'password') {
        await auth.signInWithPassword(email.trim(), password);
        return;
      }
      // Після входу повертаємося туди, де був користувач (наприклад, /invite/<token>).
      await auth.sendMagicLink(email.trim(), window.location.href);
      setSent(email.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : t('error.generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="centered">
      <form className="card narrow stack-form login-card" onSubmit={(e) => void submit(e)}>
        <h1 className="brand-lg">
          <span aria-hidden>🦀</span> {t('app.name')}
        </h1>
        <p className="muted">{t('app.tagline')}</p>
        <h2>{t('auth.title')}</h2>
        {sent && mode === 'link' ? (
          <p className="success">{t('auth.sent', { email: sent })}</p>
        ) : (
          <>
            <div className="segmented full" role="tablist" aria-label={t('auth.title')}>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'link'}
                className={mode === 'link' ? 'active' : ''}
                onClick={() => {
                  setMode('link');
                  setError(null);
                }}
              >
                {t('auth.modeLink')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'password'}
                className={mode === 'password' ? 'active' : ''}
                onClick={() => {
                  setMode('password');
                  setSent(null);
                  setError(null);
                }}
              >
                {t('auth.modePassword')}
              </button>
            </div>
            <Field label={t('auth.email')}>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
              />
            </Field>
            {mode === 'password' && (
              <Field label={t('auth.password')}>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                  }}
                />
              </Field>
            )}
            <ErrorBanner message={error} />
            <button type="submit" className="primary" disabled={busy}>
              {mode === 'password' ? t('auth.signIn') : t('auth.send')}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
