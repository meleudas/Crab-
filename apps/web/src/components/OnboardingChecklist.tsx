import { householdMonthOf, today } from '@crab/core';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronRight, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '../i18n';
import type { MessageKey } from '../i18n/uk';
import { EVENTS, emit, on } from '../lib/commands';
import { useHousehold } from '../lib/household';
import { readStored, scrollIntoViewSafe, writeStored } from '../lib/media';
import { keys, useAccounts } from '../lib/queries';
import { useServices } from '../lib/services';
import { telegramKey } from './TelegramSettings';

interface Step {
  id: string;
  title: MessageKey;
  text: MessageKey;
  done: boolean;
  cta: MessageKey;
  to?: string;
  run?: () => void;
}

const storeKey = (hid: string) => `crabs.onboarding.${hid}`;

export function markCategoriesReviewed(hid: string): void {
  const s = readStored(storeKey(hid), { dismissed: false, categories: false });
  if (!s.categories) writeStored(storeKey(hid), { ...s, categories: true });
}

/**
 * «Початок роботи»: покроковий чекліст для нового бюджету (рахунок → категорії → Telegram →
 * перша операція → ліміт). Кроки відмічаються самі за даними; чекліст можна сховати й
 * повернути з меню користувача чи палітри команд.
 */
export function OnboardingChecklist() {
  const { t } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const [state, setState] = useState(() =>
    readStored(storeKey(household.id), { dismissed: false, categories: false }),
  );
  const [stateFor, setStateFor] = useState(household.id);
  if (stateFor !== household.id) {
    setStateFor(household.id);
    setState(readStored(storeKey(household.id), { dismissed: false, categories: false }));
  }
  useEffect(
    () =>
      on(EVENTS.showChecklist, () => {
        const next = { ...readStored(storeKey(household.id), state), dismissed: false };
        writeStored(storeKey(household.id), next);
        setState(next);
        requestAnimationFrame(() => {
          scrollIntoViewSafe(document.getElementById('checklist'), { behavior: 'smooth' });
        });
      }),
    [household.id, state],
  );
  const accounts = useAccounts(household.id);
  const telegram = useQuery({ queryKey: telegramKey, queryFn: () => services.telegram.current() });
  const monthKey = householdMonthOf(
    today(household.settings.timeZone),
    household.settings.monthStartDay,
  ).key;
  const txs = useQuery({
    queryKey: [...keys.transactions(household.id), 'onboarding', monthKey],
    queryFn: () => services.transactions.list({ householdId: household.id, monthKey }),
  });
  const budgets = useQuery({
    queryKey: [...keys.budgets(household.id), 'onboarding'],
    queryFn: () => services.budgets.list(household.id),
  });
  if (state.dismissed) return null;
  if (!accounts.data || !txs.data || !budgets.data || telegram.isLoading) return null;

  const steps: Step[] = [
    {
      id: 'space',
      title: 'checklist.space',
      text: 'checklist.spaceText',
      done: true,
      cta: 'checklist.spaceCta',
      to: '/settings',
    },
    {
      id: 'accounts',
      title: 'checklist.accounts',
      text: 'checklist.accountsText',
      done: accounts.data.length > 0,
      cta: 'checklist.accountsCta',
      to: '/accounts',
    },
    {
      id: 'categories',
      title: 'checklist.categories',
      text: 'checklist.categoriesText',
      done: state.categories,
      cta: 'checklist.categoriesCta',
      to: '/categories',
    },
    {
      id: 'telegram',
      title: 'checklist.telegram',
      text: 'checklist.telegramText',
      done: Boolean(telegram.data),
      cta: 'checklist.telegramCta',
      to: '/settings#telegram',
    },
    {
      id: 'tx',
      title: 'checklist.tx',
      text: 'checklist.txText',
      done: txs.data.items.length > 0,
      cta: 'checklist.txCta',
      run: () => {
        emit(EVENTS.newTransaction);
      },
    },
    {
      id: 'limit',
      title: 'checklist.limit',
      text: 'checklist.limitText',
      done: budgets.data.length > 0,
      cta: 'checklist.limitCta',
      to: '/budgets',
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;
  const next = steps.find((s) => !s.done);
  const dismiss = () => {
    const value = { ...state, dismissed: true };
    writeStored(storeKey(household.id), value);
    setState(value);
  };
  return (
    <section className="card checklist" id="checklist" aria-labelledby="checklist-title">
      <div className="checklist-head">
        <div>
          <h2 id="checklist-title">{t('checklist.title')}</h2>
          <p className="muted small">{t('checklist.subtitle')}</p>
        </div>
        <div className="checklist-progress">
          <span className="small">
            {t('checklist.progress', { done: doneCount, total: steps.length })}
          </span>
          <span className="progress" aria-hidden>
            <span style={{ width: `${String(Math.round((doneCount / steps.length) * 100))}%` }} />
          </span>
        </div>
        <button
          type="button"
          className="icon-btn sm"
          aria-label={t('checklist.dismiss')}
          title={t('checklist.dismiss')}
          onClick={dismiss}
        >
          <X size={16} aria-hidden />
        </button>
      </div>
      <ol className="checklist-steps">
        {steps.map((s, i) => (
          <li
            key={s.id}
            className={`checklist-step ${s.done ? 'done' : ''} ${s === next ? 'next' : ''}`}
          >
            <span className="step-mark" aria-hidden>
              {s.done ? <Check size={14} strokeWidth={3} /> : i + 1}
            </span>
            <div className="step-text">
              <span className="step-title">
                {t(s.title)}
                <span className="sr-only">
                  {' '}
                  — {s.done ? t('checklist.doneLabel') : t('checklist.todoLabel')}
                </span>
              </span>
              <span className="muted small">{t(s.text)}</span>
            </div>
            {!s.done &&
              (s.to ? (
                <Link to={s.to} className={s === next ? 'button primary sm' : 'button sm'}>
                  {t(s.cta)}
                  <ChevronRight size={14} aria-hidden />
                </Link>
              ) : (
                <button type="button" className={s === next ? 'primary sm' : 'sm'} onClick={s.run}>
                  {t(s.cta)}
                  <ChevronRight size={14} aria-hidden />
                </button>
              ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
