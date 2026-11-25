import {
  type DestructiveAction,
  type DestructiveChallenge,
  type DestructivePreview,
  ConfirmationError,
} from '@crab/core';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, useI18n, type MessageKey } from '../i18n';
import { useServices } from '../lib/services';
import { ErrorBanner, Field } from './Field';

export interface EmailConfirmRequest {
  action: DestructiveAction;
  householdId: string;
  targets: readonly string[];
}

export function EmailConfirmDialog({
  request,
  onConfirmed,
  onClose,
}: {
  request: EmailConfirmRequest;
  onConfirmed: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const services = useServices();
  const [preview, setPreview] = useState<DestructivePreview | null>(null);
  const [challenge, setChallenge] = useState<DestructiveChallenge | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [now, setNow] = useState(0);
  const onConfirmedRef = useRef(onConfirmed);

  useEffect(() => {
    onConfirmedRef.current = onConfirmed;
  }, [onConfirmed]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const run = { cancelled: false };
    const isCancelled = () => run.cancelled;
    void (async () => {
      try {
        const next = await services.destructive.preview({
          action: request.action,
          householdId: request.householdId,
          targets: [...request.targets],
        });
        if (isCancelled()) return;
        setPreview(next);
        if (!next.requiresEmail) {
          await services.destructive.executeDirect({
            action: request.action,
            householdId: request.householdId,
            targets: [...next.targetIds],
          });
          if (isCancelled()) return;
          onConfirmedRef.current();
          return;
        }
        const sent = await services.destructive.request({
          action: request.action,
          householdId: request.householdId,
          targets: [...next.targetIds],
        });
        if (isCancelled()) return;
        setChallenge(sent);
      } catch (err) {
        if (isCancelled()) return;
        setError(errorMessage(t, err));
      } finally {
        if (!isCancelled()) setBusy(false);
      }
    })();
    return () => {
      run.cancelled = true;
    };
  }, [request, services, t]);

  const titleKey = `confirm.title.${request.action}` as MessageKey;
  const resendLeft = challenge
    ? Math.max(0, Math.ceil((Date.parse(challenge.resendAfter) - now) / 1000))
    : 0;

  async function submit() {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      await services.destructive.execute(challenge.id, { code: code.trim() });
      onConfirmed();
    } catch (err) {
      setError(errorMessage(t, err));
      if (err instanceof ConfirmationError && err.reason === 'locked') setCode('');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (resendLeft > 0) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await services.destructive.request({
        action: request.action,
        householdId: request.householdId,
        targets: [...(challenge?.preview.targetIds ?? request.targets)],
      });
      setChallenge(sent);
      setCode('');
    } catch (err) {
      setError(errorMessage(t, err));
    } finally {
      setBusy(false);
    }
  }

  const shown = challenge?.preview ?? preview;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="modal confirm-email"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-email-title"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <h2 id="confirm-email-title">{t(titleKey)}</h2>
        {shown && <PreviewDetails preview={shown} sent={Boolean(challenge)} />}
        {busy && !challenge && !error && <p className="muted">{t('confirm.sending')}</p>}
        {challenge && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Field label={t('confirm.code')} error={null}>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                }}
                aria-label={t('confirm.code')}
                autoFocus
              />
            </Field>
            <ErrorBanner message={error} />
            <div className="row confirm-actions">
              <button type="submit" className="danger-btn" disabled={busy || code.length !== 6}>
                {t('confirm.submit')}
              </button>
              <button type="button" onClick={() => void resend()} disabled={busy || resendLeft > 0}>
                {resendLeft > 0 ? t('confirm.resendIn', { sec: resendLeft }) : t('confirm.resend')}
              </button>
              <button type="button" className="link" onClick={onClose} disabled={busy}>
                {t('common.cancel')}
              </button>
            </div>
            <p className="muted small">{t('confirm.orLink')}</p>
          </form>
        )}
        {!challenge && error && (
          <>
            <ErrorBanner message={error} />
            <button type="button" className="link" onClick={onClose}>
              {t('common.close')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function PreviewDetails({ preview, sent }: { preview: DestructivePreview; sent: boolean }) {
  const { t } = useI18n();
  const counts: [keyof DestructivePreview['counts'], MessageKey][] = [
    ['transactions', 'confirm.counts.transactions'],
    ['transfers', 'confirm.counts.transfers'],
    ['members', 'confirm.counts.members'],
    ['contributions', 'confirm.counts.contributions'],
    ['receipts', 'confirm.counts.receipts'],
  ];
  return (
    <div className="confirm-preview">
      {preview.action === 'delete_household' && (
        <p>{t('confirm.householdHint', { name: preview.householdName })}</p>
      )}
      {preview.targetName && preview.action !== 'delete_household' && (
        <p>{t('confirm.target', { name: preview.targetName })}</p>
      )}
      <ul className="confirm-counts">
        {counts
          .filter(([key]) => preview.counts[key] > 0)
          .map(([key, msg]) => (
            <li key={key}>{t(msg, { n: preview.counts[key] })}</li>
          ))}
      </ul>
      {preview.lastMember && <p className="warn">{t('confirm.lastMember')}</p>}
      <p className="muted">
        {t(sent ? 'confirm.sent' : 'confirm.lead', { email: preview.emailMasked })}
      </p>
    </div>
  );
}
