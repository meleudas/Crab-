import type { MoneyDelta } from '@crab/core';
import { useI18n } from '../i18n';
import { fmtMoney } from '../lib/format';

/**
 * Зміна до попереднього місяця: «▲ 12 % до жовтня». `good` — який напрям вважаємо добрим
 * (витрати: down, доходи: up), від цього колір.
 */
export function DeltaBadge({
  delta,
  good,
  vs,
  compact = false,
}: {
  delta: MoneyDelta;
  good: 'up' | 'down';
  vs?: string;
  compact?: boolean;
}) {
  const { t, locale } = useI18n();
  const d = delta.delta.amount;
  if (d === 0n) {
    return compact ? null : (
      <span className="delta muted small">{t('compare.same', { month: vs ?? '' })}</span>
    );
  }
  const up = d > 0n;
  const tone = up === (good === 'up') ? 'good' : 'bad';
  const value =
    delta.deltaPct === null
      ? fmtMoney(delta.delta, locale, { sign: true })
      : `${up ? '+' : '−'}${new Intl.NumberFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', { maximumFractionDigits: 1 }).format(Math.abs(delta.deltaPct))}%`;
  const title = t('compare.previous', { amount: fmtMoney(delta.previous, locale) });
  return (
    <span className={`delta ${tone} small`} title={title}>
      {up ? '▲' : '▼'} {value}
      {!compact && vs ? ` ${t('compare.vs', { month: vs })}` : ''}
    </span>
  );
}
