import { type GoalView, ValidationError, abs } from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useState } from 'react';
import { EmailConfirmDialog, type EmailConfirmRequest } from '../components/EmailConfirmDialog';
import { ErrorBanner, Field } from '../components/Field';
import { useToast } from '../components/Toast';
import { errorMessage, useI18n } from '../i18n';
import { fmtDate, fmtMoney, moneyInputValue } from '../lib/format';
import { useHousehold } from '../lib/household';
import { keys } from '../lib/queries';
import { useServices } from '../lib/services';
import { Select } from '../components/ui/Select';
import { EmptyState, PageHeader } from '../components/ui/primitives';
import { Target } from 'lucide-react';

interface GoalForm {
  name: string;
  target: string;
  deadline: string;
  priority: string;
  isShared: boolean;
}

const EMPTY: GoalForm = { name: '', target: '', deadline: '', priority: '3', isShared: true };

/** Цілі накопичень (фаза 7): прогрес, прогноз за середніми заощадженнями, явний «внесок». */
export function GoalsPage() {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const queryClient = useQueryClient();
  const base = household.settings.baseCurrency;
  const overview = useQuery({
    queryKey: keys.goals(household.id),
    queryFn: () => services.goals.overview(household.id),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: keys.goals(household.id) });

  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<GoalForm>(EMPTY);
  const [confirm, setConfirm] = useState<EmailConfirmRequest | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const input = {
        name: form.name,
        target: form.target,
        deadline: form.deadline === '' ? null : form.deadline,
        priority: Number(form.priority),
        isShared: form.isShared,
      };
      return editing
        ? services.goals.update(household.id, editing, input)
        : services.goals.create({ householdId: household.id, ...input });
    },
    onSuccess: async () => {
      setEditing(null);
      setForm(EMPTY);
      await refresh();
    },
  });
  const fieldError = (field: string) =>
    save.error instanceof ValidationError && save.error.field === field
      ? errorMessage(t, save.error)
      : null;
  const archive = useMutation({
    mutationFn: (v: { id: string; archived: boolean }) =>
      services.goals.update(household.id, v.id, { archived: v.archived }),
    onSuccess: refresh,
  });

  const data = overview.data;
  const savings = data?.savings;
  const title = editing ? t('goals.editTitle') : t('goals.new');
  const set = <K extends keyof GoalForm>(k: K, v: GoalForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
  };

  return (
    <div className="page">
      <PageHeader title={t('nav.goals')} subtitle={t('goals.subtitle')} />
      <div className="grid-2">
        <section className="card" aria-label={t('goals.title')}>
          <h2>{t('goals.title')}</h2>
          {savings && (
            <p className="goal-savings">
              {savings.monthly && savings.monthly.amount > 0n
                ? t('goals.savings', {
                    amount: fmtMoney(savings.monthly, locale),
                    n: String(savings.months.filter((m) => m.transactions > 0).length),
                  })
                : t('goals.noSavings')}
            </p>
          )}
          {data?.goals.length === 0 ? (
            <EmptyState icon={<Target size={28} />} title={t('goals.empty')} />
          ) : (
            <ul className="goals">
              {data?.goals.map((v) => (
                <GoalRowView
                  key={v.goal.id}
                  view={v}
                  onEdit={() => {
                    setEditing(v.goal.id);
                    setForm({
                      name: v.goal.name,
                      target: moneyInputValue(v.goal.target),
                      deadline: v.goal.deadline ?? '',
                      priority: String(v.goal.priority),
                      isShared: v.goal.isShared,
                    });
                  }}
                  onArchive={() => {
                    archive.mutate({ id: v.goal.id, archived: true });
                  }}
                  onChanged={refresh}
                />
              ))}
            </ul>
          )}
          <p className="muted small">{t('goals.savingsHint')}</p>
          {(data?.archived.length ?? 0) > 0 && (
            <div className="archived">
              <h3>{t('goals.archived')}</h3>
              <ul className="plain-list">
                {data?.archived.map((g) => (
                  <li key={g.id}>
                    {g.name} ·{' '}
                    {t('goals.progress', {
                      saved: fmtMoney(g.saved, locale),
                      target: fmtMoney(g.target, locale),
                    })}{' '}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        archive.mutate({ id: g.id, archived: false });
                      }}
                    >
                      {t('common.restore')}
                    </button>{' '}
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => {
                        setConfirm({
                          action: 'delete_goal',
                          householdId: household.id,
                          targets: [g.id],
                        });
                      }}
                    >
                      {t('common.delete')}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ErrorBanner message={archive.error ? errorMessage(t, archive.error) : null} />
          {confirm && (
            <EmailConfirmDialog
              key={`${confirm.action}:${confirm.targets.join(',')}`}
              request={confirm}
              onClose={() => {
                setConfirm(null);
              }}
              onConfirmed={() => {
                setConfirm(null);
                void refresh();
              }}
            />
          )}
        </section>
        <form
          className="card"
          aria-label={title}
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <h2>{title}</h2>
          <Field label={t('goals.name')} error={fieldError('name')}>
            <input
              value={form.name}
              onChange={(e) => {
                set('name', e.target.value);
              }}
            />
          </Field>
          <div className="row">
            <Field label={t('goals.target', { currency: base })} error={fieldError('target')}>
              <input
                inputMode="decimal"
                value={form.target}
                placeholder="0"
                onChange={(e) => {
                  set('target', e.target.value);
                }}
              />
            </Field>
            <Field label={t('goals.priority')} error={fieldError('priority')}>
              <Select
                value={form.priority}
                onChange={(v) => {
                  set('priority', v);
                }}
                options={['1', '2', '3', '4', '5'].map((p) => ({ value: p, label: p }))}
              />
            </Field>
          </div>
          <Field label={t('goals.deadline')} error={fieldError('deadline')}>
            <input
              type="date"
              value={form.deadline}
              onChange={(e) => {
                set('deadline', e.target.value);
              }}
            />
          </Field>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={form.isShared}
              onChange={(e) => {
                set('isShared', e.target.checked);
              }}
            />{' '}
            {t('goals.shared')}
          </label>
          <ErrorBanner
            message={
              save.error && !(save.error instanceof ValidationError)
                ? errorMessage(t, save.error)
                : null
            }
          />
          <div className="row">
            <button type="submit" className="primary" disabled={save.isPending}>
              {t('common.save')}
            </button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  setForm(EMPTY);
                }}
              >
                {t('common.cancel')}
              </button>
            )}
          </div>
          <p className="muted small">{t('goals.contributeHint')}</p>
        </form>
      </div>
    </div>
  );
}

function GoalRowView({
  view,
  onEdit,
  onArchive,
  onChanged,
}: {
  view: GoalView;
  onEdit: () => void;
  onArchive: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { t, locale } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const toast = useToast();
  const { goal } = view;
  const [mode, setMode] = useState<'contribute' | 'withdraw' | null>(null);
  const [amount, setAmount] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const history = useQuery({
    queryKey: [...keys.goals(household.id), 'contributions', goal.id, goal.contributions],
    queryFn: () => services.goals.contributions(household.id, goal.id),
    enabled: showHistory,
  });
  const contribute = useMutation({
    mutationFn: () =>
      services.goals.contribute({
        householdId: household.id,
        goalId: goal.id,
        amount,
        withdraw: mode === 'withdraw',
      }),
    onSuccess: async ({ contribution }) => {
      const text = fmtMoney(abs(contribution.amount), locale);
      toast.show(
        t(contribution.amount.amount < 0n ? 'goals.withdrawn' : 'goals.contributed', {
          amount: text,
          name: goal.name,
        }),
      );
      setMode(null);
      setAmount('');
      await onChanged();
    },
  });
  const removeContribution = useMutation({
    mutationFn: (id: string) => services.goals.removeContribution(id),
    onSuccess: onChanged,
  });
  const pct = Math.floor(view.progress * 100);
  const parts = [t(`goals.status.${view.status}`)];
  if (view.forecastDate && view.status !== 'achieved')
    parts.push(
      t('goals.forecast', {
        month: fmtDate(view.forecastDate, locale, { month: 'long', year: 'numeric' }),
      }),
    );
  if (goal.deadline)
    parts.push(
      t('goals.deadlineOn', {
        date: fmtDate(goal.deadline, locale, { day: 'numeric', month: 'long', year: 'numeric' }),
      }),
    );
  if (view.requiredMonthly && view.status !== 'achieved' && view.status !== 'overdue')
    parts.push(t('goals.required', { amount: fmtMoney(view.requiredMonthly, locale) }));

  return (
    <li className={`goal ${view.status}`}>
      <div className="breakdown-head">
        <strong>
          🎯 {goal.name}
          {!goal.isShared && <span className="muted small"> · {t('goals.personal')}</span>}
        </strong>
        <span>
          {t('goals.progress', {
            saved: fmtMoney(goal.saved, locale),
            target: fmtMoney(goal.target, locale),
          })}
        </span>
      </div>
      <div
        className="bar"
        role="progressbar"
        aria-label={goal.name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span style={{ width: `${String(Math.max(2, Math.min(100, pct)))}%` }} />
      </div>
      <div className="budget-foot small">
        <span className={`status ${view.status}`}>
          {pct}% · {parts.join(' · ')}
        </span>
        <span className="budget-actions">
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode('contribute');
            }}
          >
            ➕ {t('goals.contribute')}
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setMode('withdraw');
            }}
          >
            ➖ {t('goals.withdraw')}
          </button>
          <button
            type="button"
            className="link"
            onClick={() => {
              setShowHistory((v) => !v);
            }}
          >
            {t('goals.history')} ({goal.contributions})
          </button>
          <button type="button" className="link" onClick={onEdit}>
            {t('common.edit')}
          </button>
          <button type="button" className="link" onClick={onArchive}>
            {t('common.archive')}
          </button>
        </span>
      </div>
      {mode && (
        <form
          className="inline-form"
          aria-label={`${t(mode === 'withdraw' ? 'goals.withdraw' : 'goals.contribute')}: ${goal.name}`}
          onSubmit={(e: SyntheticEvent) => {
            e.preventDefault();
            contribute.mutate();
          }}
        >
          <Field
            label={t('goals.amount', { currency: household.settings.baseCurrency })}
            error={contribute.error ? errorMessage(t, contribute.error) : null}
          >
            <input
              inputMode="decimal"
              autoFocus
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
              }}
            />
          </Field>
          <button type="submit" className="primary" disabled={contribute.isPending}>
            {t(mode === 'withdraw' ? 'goals.withdraw' : 'goals.contribute')}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode(null);
              contribute.reset();
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      )}
      {showHistory && (
        <ul className="plain-list small" aria-label={`${t('goals.history')}: ${goal.name}`}>
          {history.data?.length === 0 && <li className="muted">{t('goals.noContributions')}</li>}
          {history.data?.map((c) => (
            <li key={c.id}>
              {fmtDate(c.localDate, locale)} ·{' '}
              <span className={c.amount.amount < 0n ? 'expense' : 'income'}>
                {fmtMoney(c.amount, locale, { sign: true })}
              </span>{' '}
              <button
                type="button"
                className="link"
                onClick={() => {
                  removeContribution.mutate(c.id);
                }}
              >
                {t('common.delete')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
