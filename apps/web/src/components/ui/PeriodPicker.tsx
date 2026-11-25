import { type LocalDate, addDays, nextHouseholdMonth, previousHouseholdMonth } from '@crab/core';
import * as Popover from '@radix-ui/react-popover';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { type DateRange, DayPicker } from 'react-day-picker';
import { enGB } from 'react-day-picker/locale/en-GB';
import { uk } from 'react-day-picker/locale/uk';
import 'react-day-picker/style.css';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/uk';
import { fmtDate, fmtMonthTitle } from '../../lib/format';
import { useIsNarrow } from '../../lib/media';
import {
  type Period,
  type PresetId,
  fromDate,
  presetPeriod,
  samePeriod,
  toDate,
} from '../../lib/period';

const PRESETS: { id: PresetId; label: MessageKey }[] = [
  { id: 'thisMonth', label: 'period.thisMonth' },
  { id: 'lastMonth', label: 'period.lastMonth' },
  { id: 'last3', label: 'period.last3' },
  { id: 'thisYear', label: 'period.thisYear' },
  { id: 'lastYear', label: 'period.lastYear' },
];

export function periodTitle(period: Period, locale: 'uk' | 'en'): string {
  if (period.kind === 'month') return fmtMonthTitle(period.month.end, locale);
  const sameYear = period.from.slice(0, 4) === period.to.slice(0, 4);
  const from = fmtDate(period.from, locale, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  const to = fmtDate(period.to, locale, { day: 'numeric', month: 'short', year: 'numeric' });
  return `${from} — ${to}`;
}

export function periodRange(period: Period, locale: 'uk' | 'en'): string {
  const from = period.kind === 'month' ? period.month.start : period.from;
  const to = period.kind === 'month' ? addDays(period.month.end, -1) : period.to;
  return `${fmtDate(from, locale)} — ${fmtDate(to, locale)}`;
}

/**
 * Вибір періоду: стрілки місяць назад/вперед, пресети (з урахуванням дня початку місяця)
 * і календар діапазону (українська локаль, тиждень з понеділка, клавіатура — стрілки/PgUp/PgDn).
 */
export function PeriodPicker({
  value,
  onChange,
  today,
  startDay,
  compact,
}: {
  value: Period;
  onChange: (period: Period) => void;
  today: LocalDate;
  startDay: number;
  compact?: boolean;
}) {
  const { t, locale } = useI18n();
  const narrow = useIsNarrow();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>(undefined);
  const current: DateRange =
    value.kind === 'month'
      ? { from: toDate(value.month.start), to: toDate(addDays(value.month.end, -1)) }
      : { from: toDate(value.from), to: toDate(value.to) };
  const selected = draft ?? current;
  const pick = (p: Period) => {
    onChange(p);
    setDraft(undefined);
    setOpen(false);
  };
  const step = (dir: -1 | 1) => {
    if (value.kind !== 'month') return;
    pick({
      kind: 'month',
      month:
        dir < 0
          ? previousHouseholdMonth(value.month, startDay)
          : nextHouseholdMonth(value.month, startDay),
    });
  };
  return (
    <div className={compact ? 'period compact' : 'period'}>
      {value.kind === 'month' && (
        <button
          type="button"
          className="icon-btn bordered"
          aria-label={t('month.prev')}
          onClick={() => {
            step(-1);
          }}
        >
          <ChevronLeft size={18} aria-hidden />
        </button>
      )}
      <Popover.Root
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setDraft(undefined);
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className="period-trigger"
            data-testid="period-picker"
            aria-label={`${t('period.label')}: ${periodTitle(value, locale)}`}
          >
            <CalendarDays size={18} aria-hidden className="muted" />
            <span className="period-text">
              <span className="period-title">{periodTitle(value, locale)}</span>
              {!compact && <span className="period-range">{periodRange(value, locale)}</span>}
            </span>
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="popover period-popover"
            align="start"
            sideOffset={8}
            collisionPadding={12}
          >
            <div className="period-body">
              <div className="period-presets" role="group" aria-label={t('period.presets')}>
                {PRESETS.map((p) => {
                  const period = presetPeriod(p.id, today, startDay);
                  const active = samePeriod(period, value);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={active ? 'preset active' : 'preset'}
                      aria-pressed={active}
                      onClick={() => {
                        pick(period);
                      }}
                    >
                      {t(p.label)}
                    </button>
                  );
                })}
                <p className="muted small period-note">
                  {startDay === 1
                    ? t('period.calendarMonths')
                    : t('period.startDayNote', { day: startDay })}
                </p>
              </div>
              <div className="period-calendar">
                <DayPicker
                  mode="range"
                  locale={locale === 'uk' ? uk : enGB}
                  weekStartsOn={1}
                  numberOfMonths={narrow ? 1 : 2}
                  defaultMonth={selected.from ?? new Date()}
                  selected={selected}
                  onSelect={(range) => {
                    setDraft(range);
                  }}
                  autoFocus
                />
                <div className="period-actions">
                  <span className="muted small">
                    {draft?.from
                      ? draft.to
                        ? `${fmtDate(fromDate(draft.from), locale)} — ${fmtDate(fromDate(draft.to), locale)}`
                        : t('period.pickEnd')
                      : t('period.pickHint')}
                  </span>
                  <button
                    type="button"
                    className="primary sm"
                    disabled={!draft?.from}
                    onClick={() => {
                      if (!draft?.from) return;
                      const from = fromDate(draft.from);
                      const to = fromDate(draft.to ?? draft.from);
                      pick({ kind: 'range', from, to });
                    }}
                  >
                    {t('period.apply')}
                  </button>
                </div>
              </div>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {value.kind === 'month' && (
        <button
          type="button"
          className="icon-btn bordered"
          aria-label={t('month.next')}
          onClick={() => {
            step(1);
          }}
        >
          <ChevronRight size={18} aria-hidden />
        </button>
      )}
    </div>
  );
}
