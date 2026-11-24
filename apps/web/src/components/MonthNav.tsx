import {
  type HouseholdMonth,
  addDays,
  householdMonthByKey,
  householdMonthOf,
  nextHouseholdMonth,
  previousHouseholdMonth,
  today,
} from '@crab/core';
import { useSearchParams } from 'react-router';
import { useI18n } from '../i18n';
import { fmtDate, fmtMonthTitle } from '../lib/format';
import { useHousehold } from '../lib/household';

function safeMonth(key: string, startDay: number): HouseholdMonth | null {
  try {
    return householdMonthByKey(key, startDay);
  } catch {
    return null;
  }
}

/** Бюджетний місяць із параметра `?m=YYYY-MM` (за замовчуванням — поточний) і query-параметри. */
export function useMonthParams() {
  const household = useHousehold();
  const [params, setParams] = useSearchParams();
  const startDay = household.settings.monthStartDay;
  const currentKey = householdMonthOf(today(household.settings.timeZone), startDay).key;
  const month =
    safeMonth(params.get('m') ?? currentKey, startDay) ?? householdMonthByKey(currentKey, startDay);
  const setParam = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  return { month, params, setParam, startDay };
}

export function MonthNav({
  month,
  startDay,
  onChange,
}: {
  month: HouseholdMonth;
  startDay: number;
  onChange: (key: string) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <div className="month-nav">
      <button
        type="button"
        aria-label={t('month.prev')}
        onClick={() => {
          onChange(previousHouseholdMonth(month, startDay).key);
        }}
      >
        ‹
      </button>
      <div>
        <h1>{fmtMonthTitle(month.end, locale)}</h1>
        <p className="muted small">
          {t('month.range', {
            from: fmtDate(month.start, locale),
            to: fmtDate(addDays(month.end, -1), locale),
          })}
        </p>
      </div>
      <button
        type="button"
        aria-label={t('month.next')}
        onClick={() => {
          onChange(nextHouseholdMonth(month, startDay).key);
        }}
      >
        ›
      </button>
    </div>
  );
}
