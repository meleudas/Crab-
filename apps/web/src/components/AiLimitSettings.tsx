import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { useI18n, errorMessage } from '../i18n';
import { useHousehold } from '../lib/household';
import { keys } from '../lib/queries';
import { useServices } from '../lib/services';
import { ErrorBanner, Field } from './Field';
import { useToast } from './Toast';

const usd = (v: number) => `$${v.toFixed(2)}`;

/** Денний ліміт витрат на AI (рішення фази 6): змінює owner; видно всім учасникам. */
export function AiLimitSettings() {
  const { t } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const toast = useToast();
  const isOwner = household.role === 'owner';
  const usage = useQuery({
    queryKey: keys.aiUsage(household.id),
    queryFn: () => services.households.aiUsage(household.id),
  });
  const [value, setValue] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      services.households.setAiDailyLimit(household.id, Number((value ?? '').replace(',', '.'))),
    onSuccess: async () => {
      toast.show(t('settings.saved'));
      setValue(null);
      await queryClient.invalidateQueries({ queryKey: keys.aiUsage(household.id) });
    },
  });
  const data = usage.data;
  const pct =
    data && data.limitUsd > 0 ? Math.min(100, (data.spentUsd / data.limitUsd) * 100) : 100;
  return (
    <section className="card" aria-labelledby="ai-limit-title">
      <h2 id="ai-limit-title">{t('ai.title')}</h2>
      <p className="muted small">{t('ai.hint')}</p>
      <p className="muted small">{t('ai.alertsHint')}</p>
      {data && (
        <>
          <p>
            {t('ai.today', { spent: usd(data.spentUsd), limit: usd(data.limitUsd) })}
            {data.limitUsd > 0 && data.spentUsd >= data.limitUsd && (
              <span className="badge warn">{t('ai.capped')}</span>
            )}
            {data.limitUsd === 0 && <span className="badge warn">{t('ai.off')}</span>}
          </p>
          <div
            className="bar"
            role="progressbar"
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${String(pct)}%` }} />
          </div>
        </>
      )}
      {isOwner ? (
        <form
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label={t('ai.limit')}>
            <input
              inputMode="decimal"
              value={value ?? (data ? String(data.limitUsd) : '')}
              onChange={(e) => {
                setValue(e.target.value);
              }}
            />
          </Field>
          <ErrorBanner message={save.error ? errorMessage(t, save.error) : null} />
          <button type="submit" className="primary" disabled={value === null}>
            {t('common.save')}
          </button>
        </form>
      ) : (
        <p className="muted small">{t('ai.ownerOnly')}</p>
      )}
    </section>
  );
}
