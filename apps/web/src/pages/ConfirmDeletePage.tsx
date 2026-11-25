import { type DestructivePreview, ConfirmationError } from '@crab/core';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ErrorBanner } from '../components/Field';
import { errorMessage, useI18n, type MessageKey } from '../i18n';
import { useServices } from '../lib/services';

export function ConfirmDeletePage() {
  const { t } = useI18n();
  const services = useServices();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const id = params.get('id') ?? '';
  const token = params.get('token') ?? '';
  const [preview, setPreview] = useState<DestructivePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void services.destructive
      .getChallenge(id)
      .then((c) => {
        if (!cancelled) setPreview(c.preview);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(t, err));
      });
    return () => {
      cancelled = true;
    };
  }, [id, services, t]);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await services.destructive.execute(id, { linkToken: token });
      setDone(true);
      window.setTimeout(() => {
        void navigate('/settings');
      }, 1200);
    } catch (err) {
      setError(errorMessage(t, err));
      if (err instanceof ConfirmationError && err.reason === 'used') setDone(true);
    } finally {
      setBusy(false);
    }
  }

  const titleKey = (
    preview ? `confirm.title.${preview.action}` : 'confirm.pageTitle'
  ) as MessageKey;

  return (
    <div className="page confirm-page">
      <div className="card narrow">
        <h1>{t(titleKey)}</h1>
        {!id || !token ? (
          <p>{t('confirm.pageMissing')}</p>
        ) : done ? (
          <p className="success">{t('confirm.done')}</p>
        ) : (
          <>
            {preview && (
              <div className="confirm-preview">
                {preview.action === 'delete_household' && (
                  <p>{t('confirm.householdHint', { name: preview.householdName })}</p>
                )}
                {preview.targetName && preview.action !== 'delete_household' && (
                  <p>{t('confirm.target', { name: preview.targetName })}</p>
                )}
                {preview.lastMember && <p className="warn">{t('confirm.lastMember')}</p>}
              </div>
            )}
            <ErrorBanner message={error} />
            <button
              type="button"
              className="danger-btn"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {t('confirm.pageCta')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
