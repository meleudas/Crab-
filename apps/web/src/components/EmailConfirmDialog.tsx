import {
  type DestructiveAction,
  type DestructiveChallenge,
  type DestructivePreview,
} from '@crab/core';
import { useEffect, useId, useRef, useState } from 'react';
import { errorMessage, useI18n, type MessageKey } from '../i18n';
import { useServices } from '../lib/services';
import { ErrorBanner } from './Field';
import { OtpInput } from './ui/OtpInput';
import { Modal } from './ui/primitives';

/** Довжина коду з листа (6 цифр, див. destructive-confirm). */
const CODE_LENGTH = 6;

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
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const otpId = useId();
  const typeId = useId();
  const [now, setNow] = useState(() => Date.now());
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
        if (!next.requiresEmail && !next.requiresTypedConfirm) {
          await services.destructive.executeDirect({
            action: request.action,
            householdId: request.householdId,
            targets: [...next.targetIds],
          });
          if (isCancelled()) return;
          onConfirmedRef.current();
          return;
        }
        if (next.requiresTypedConfirm) return;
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
  const shown = challenge?.preview ?? preview;
  const phrase = shown?.confirmPhrase ?? '';
  const typedOk = shown?.requiresTypedConfirm === true && typed.trim() === phrase;

  async function submit(value: string) {
    const full = value.replace(/\s/g, '');
    if (!challenge || busy || full.length !== CODE_LENGTH) return;
    setBusy(true);
    setError(null);
    try {
      await services.destructive.execute(challenge.id, { code: full });
      onConfirmed();
    } catch (err) {
      setError(errorMessage(t, err));
      // Невірний чи заблокований код — очищаємо клітинки й повертаємо фокус на першу.
      setCode('');
      setAttempt((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }

  async function submitTyped() {
    if (!shown?.requiresTypedConfirm || busy || !typedOk) return;
    setBusy(true);
    setError(null);
    try {
      await services.destructive.executeDirect({
        action: request.action,
        householdId: request.householdId,
        targets: [...shown.targetIds],
        confirmText: typed.trim(),
      });
      onConfirmed();
    } catch (err) {
      setError(errorMessage(t, err));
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

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={t(titleKey)}
    >
      <div className="confirm-email">
        {shown && <PreviewDetails preview={shown} sent={Boolean(challenge)} />}
        {busy && !shown && !error && <p className="muted">{t('confirm.loading')}</p>}
        {shown?.requiresTypedConfirm && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitTyped();
            }}
          >
            <p className="confirm-type-lead">{t('confirm.typeLead')}</p>
            <p className="confirm-type-copy">
              {t('confirm.typeCopy')} <code className="confirm-phrase">{phrase}</code>
            </p>
            <div className="field">
              <label className="field-label" htmlFor={typeId}>
                {t('confirm.typeLabel')}
              </label>
              <input
                id={typeId}
                className="confirm-type-input"
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                  if (error) setError(null);
                }}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus
                disabled={busy}
              />
            </div>
            <ErrorBanner message={error} />
            <div className="actions confirm-actions">
              <button type="button" className="ghost" onClick={onClose} disabled={busy}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="primary danger" disabled={busy || !typedOk}>
                {t('confirm.submit')}
              </button>
            </div>
          </form>
        )}
        {challenge && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(code);
            }}
          >
            <div className="field">
              <span className="field-label" id={`${otpId}-label`}>
                {t('confirm.code')}
              </span>
              <OtpInput
                key={attempt}
                length={CODE_LENGTH}
                value={code}
                onChange={(v) => {
                  setCode(v);
                  if (error) setError(null);
                }}
                onComplete={(full) => {
                  void submit(full);
                }}
                label={t('confirm.code')}
                invalid={Boolean(error)}
                disabled={busy}
                autoFocus
                describedBy={error ? `${otpId}-error` : undefined}
              />
            </div>
            <div id={`${otpId}-error`}>
              <ErrorBanner message={error} />
            </div>
            <button
              type="button"
              className="link sm otp-resend"
              onClick={() => void resend()}
              disabled={busy || resendLeft > 0}
            >
              {resendLeft > 0 ? t('confirm.resendIn', { sec: resendLeft }) : t('confirm.resend')}
            </button>
            <div className="actions confirm-actions">
              <button type="button" className="ghost" onClick={onClose} disabled={busy}>
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="primary danger"
                disabled={busy || code.replace(/\s/g, '').length !== CODE_LENGTH}
              >
                {t('confirm.submit')}
              </button>
            </div>
            <p className="muted small">{t('confirm.orLink')}</p>
          </form>
        )}
        {!challenge && !shown?.requiresTypedConfirm && error && (
          <>
            <ErrorBanner message={error} />
            <div className="actions">
              <button type="button" onClick={onClose}>
                {t('common.close')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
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
  const consequenceKey = `confirm.consequences.${preview.action}` as MessageKey;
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
      <p className="confirm-consequences">
        {t(consequenceKey, { name: preview.targetName ?? preview.householdName })}
      </p>
      {preview.requiresTypedConfirm ? null : (
        <p className="muted">
          {t(sent ? 'confirm.sent' : 'confirm.lead', { email: preview.emailMasked })}
        </p>
      )}
    </div>
  );
}
