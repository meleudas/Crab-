import {
  type HouseholdMonth,
  addDays,
  householdMonthByKey,
  householdMonthOf,
  nextHouseholdMonth,
  previousHouseholdMonth,
  today,
} from '@crab/core';
import * as Popover from '@radix-ui/react-popover';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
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
  // Останні параметри — синхронно: функціональна форма setSearchParams у react-router не
  // ставить оновлення в чергу, тож дві швидкі зміни фільтрів перетирали б одна одну.
  const latest = useRef(params);
  useEffect(() => {
    latest.current = params;
  }, [params]);
  const setParam = (name: string, value: string) => {
    const next = new URLSearchParams(latest.current);
    if (value) next.set(name, value);
    else next.delete(name);
    latest.current = next;
    setParams(next, { replace: true });
  };
  return { month, params, setParam, startDay };
}

/** Місяць: стрілки ‹ › і поповер із сіткою місяців року (клавіатура: стрілки, Enter). */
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
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => Number(month.key.slice(0, 4)));
  const currentKey = month.key;
  const monthName = (m: number) =>
    new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : 'en-GB', {
      month: 'short',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(2026, m - 1, 15)));
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[Math.min(11, Math.max(0, index + delta))]?.focus();
  };
  return (
    <div className="period">
      <button
        type="button"
        className="icon-btn bordered"
        aria-label={t('month.prev')}
        onClick={() => {
          onChange(previousHouseholdMonth(month, startDay).key);
        }}
      >
        <ChevronLeft size={18} aria-hidden />
      </button>
      <Popover.Root
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) setYear(Number(month.key.slice(0, 4)));
        }}
      >
        <Popover.Trigger asChild>
          <button type="button" className="period-trigger" aria-label={t('month.pick')}>
            <CalendarDays size={18} aria-hidden className="muted" />
            <span className="period-text">
              <span className="period-title">{fmtMonthTitle(month.end, locale)}</span>
              <span className="period-range">
                {t('month.range', {
                  from: fmtDate(month.start, locale),
                  to: fmtDate(addDays(month.end, -1), locale),
                })}
              </span>
            </span>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="popover month-popover"
            align="start"
            sideOffset={8}
            collisionPadding={12}
          >
            <div className="month-popover-head">
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t('month.prevYear')}
                onClick={() => {
                  setYear((y) => y - 1);
                }}
              >
                <ChevronLeft size={16} aria-hidden />
              </button>
              <strong>{year}</strong>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t('month.nextYear')}
                onClick={() => {
                  setYear((y) => y + 1);
                }}
              >
                <ChevronRight size={16} aria-hidden />
              </button>
            </div>
            <div className="month-grid" onKeyDown={onGridKey}>
              {Array.from({ length: 12 }, (_, i) => {
                const key = `${String(year)}-${String(i + 1).padStart(2, '0')}`;
                const active = key === currentKey;
                return (
                  <button
                    key={key}
                    type="button"
                    className={active ? 'active' : ''}
                    aria-pressed={active}
                    autoFocus={active}
                    onClick={() => {
                      onChange(key);
                      setOpen(false);
                    }}
                  >
                    {monthName(i + 1)}
                  </button>
                );
              })}
            </div>
            {startDay !== 1 && (
              <p className="muted small">{t('period.startDayNote', { day: startDay })}</p>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button
        type="button"
        className="icon-btn bordered"
        aria-label={t('month.next')}
        onClick={() => {
          onChange(nextHouseholdMonth(month, startDay).key);
        }}
      >
        <ChevronRight size={18} aria-hidden />
      </button>
    </div>
  );
}
