import type { AdvisorAction, AdvisorMessage } from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ErrorBanner } from '../components/Field';
import { useToast } from '../components/Toast';
import { errorMessage, useI18n } from '../i18n';
import type { MessageKey } from '../i18n/uk';
import { AdvisorRateLimitedError, AdvisorUnavailableError, useAdvisorClient } from '../lib/advisor';
import { useHousehold } from '../lib/household';
import { keys } from '../lib/queries';
import { useServices } from '../lib/services';
import { PageHeader } from '../components/ui/primitives';

const SUGGESTIONS: readonly MessageKey[] = [
  'advisor.q.month',
  'advisor.q.why',
  'advisor.q.budgets',
  'advisor.q.goals',
  'advisor.q.budget',
];

/** Рядки «📅 Період …» — підпис з періодом і фільтрами; решта — текст відповіді. */
function splitScope(content: string): { scope: string[]; body: string } {
  const lines = content.split('\n');
  const scope: string[] = [];
  while (lines[0]?.startsWith('📅')) scope.push((lines.shift() ?? '').replace(/^📅\s*/, ''));
  while (lines[0]?.trim() === '') lines.shift();
  return { scope, body: lines.join('\n') };
}

function Bubble({ message }: { message: AdvisorMessage }) {
  const { t } = useI18n();
  const mine = message.role === 'user';
  const { scope, body } = mine ? { scope: [], body: message.content } : splitScope(message.content);
  return (
    <li className={`bubble ${mine ? 'mine' : 'theirs'}`} data-testid="advisor-message">
      {scope.map((s) => (
        <p key={s} className="scope" data-testid="advisor-scope">
          <span aria-hidden>📅 </span>
          {s}
        </p>
      ))}
      <p className="body">{body}</p>
      {message.channel === 'telegram' && (
        <span className="muted small">{t('advisor.fromTelegram')}</span>
      )}
    </li>
  );
}

function ActionCard({ action, onDone }: { action: AdvisorAction; onDone: () => Promise<unknown> }) {
  const { t } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const toast = useToast();
  const queryClient = useQueryClient();
  const confirm = useMutation({
    mutationFn: () => services.advisor.confirm(household.id, action.id),
    onSuccess: async (a) => {
      toast.show(
        t(a.kind === 'budget' ? 'advisor.budgetSaved' : 'advisor.goalSaved', {
          summary: a.summary,
        }),
      );
      await queryClient.invalidateQueries({
        queryKey: a.kind === 'budget' ? keys.budgets(household.id) : keys.goals(household.id),
      });
      await onDone();
    },
  });
  const cancel = useMutation({
    mutationFn: () => services.advisor.cancel(household.id, action.id),
    onSuccess: onDone,
  });
  const error = confirm.error ?? cancel.error;
  return (
    <div className="card action-card" role="group" aria-label={t('advisor.proposal')}>
      <p className="muted small">
        {t(action.kind === 'budget' ? 'advisor.proposalBudget' : 'advisor.proposalGoal')}
      </p>
      <p className="action-summary">{action.summary}</p>
      <ErrorBanner message={error ? errorMessage(t, error) : null} />
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={confirm.isPending || cancel.isPending}
          onClick={() => {
            confirm.mutate();
          }}
        >
          {t('advisor.confirm')}
        </button>
        <button
          type="button"
          disabled={confirm.isPending || cancel.isPending}
          onClick={() => {
            cancel.mutate();
          }}
        >
          {t('common.cancel')}
        </button>
      </div>
      <p className="muted small">{t('advisor.confirmHint')}</p>
    </div>
  );
}

export function AdvisorPage() {
  const { t } = useI18n();
  const household = useHousehold();
  const services = useServices();
  const client = useAdvisorClient();
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState('');
  const [capped, setCapped] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const key = ['advisor', household.id] as const;
  const history = useQuery({
    queryKey: [...key, 'history'],
    queryFn: () => services.advisor.history(household.id, 40),
  });
  const pending = useQuery({
    queryKey: [...key, 'pending'],
    queryFn: () => services.advisor.pending(household.id),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const ask = useMutation({
    mutationFn: (q: string) => {
      if (!client) throw new AdvisorUnavailableError(null);
      return client.ask(household.id, q);
    },
    onSuccess: async (turn) => {
      setCapped(turn.status === 'capped');
      setQuestion('');
      await refresh();
    },
  });
  const clear = useMutation({
    mutationFn: () => services.advisor.clearHistory(household.id),
    onSuccess: refresh,
  });
  const messages = history.data ?? [];
  useEffect(() => {
    const el = endRef.current;
    // jsdom не має scrollIntoView
    if (el && 'scrollIntoView' in el) el.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (q !== '' && !ask.isPending) ask.mutate(q);
  };
  const askError =
    ask.error instanceof AdvisorRateLimitedError
      ? t('advisor.rateLimited', {
          min: String(Math.max(1, Math.ceil(ask.error.retryAfterSec / 60))),
        })
      : ask.error instanceof AdvisorUnavailableError
        ? t('advisor.unavailable')
        : ask.error
          ? errorMessage(t, ask.error)
          : null;

  return (
    <div className="page advisor">
      <PageHeader
        title={t('advisor.title')}
        subtitle={t('advisor.hint')}
        actions={
          messages.length > 0 && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                clear.mutate();
              }}
            >
              {t('advisor.clear')}
            </button>
          )
        }
      />
      {capped && (
        <p className="banner warning" role="status">
          {t('advisor.capped')} <Link to="/analytics">{t('nav.analytics')}</Link>
        </p>
      )}
      <ErrorBanner message={askError} />
      <div className="card chat">
        {history.isLoading && <p className="muted">{t('common.loading')}</p>}
        {!history.isLoading && messages.length === 0 && (
          <div className="chat-empty">
            <p className="muted">{t('advisor.empty')}</p>
            <div className="chips">
              {SUGGESTIONS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setQuestion(t(k));
                  }}
                >
                  {t(k)}
                </button>
              ))}
            </div>
          </div>
        )}
        <ol className="messages" aria-live="polite">
          {messages.map((m) => (
            <Bubble key={m.id} message={m} />
          ))}
          {ask.isPending && (
            <li className="bubble theirs muted" data-testid="advisor-thinking">
              {t('advisor.thinking')}
            </li>
          )}
        </ol>
        <div ref={endRef} />
      </div>
      {(pending.data ?? []).map((a) => (
        <ActionCard key={a.id} action={a} onDone={refresh} />
      ))}
      <form className="ask-form" onSubmit={submit}>
        <label className="sr-only" htmlFor="advisor-question">
          {t('advisor.question')}
        </label>
        <input
          id="advisor-question"
          value={question}
          maxLength={1000}
          placeholder={t('advisor.placeholder')}
          onChange={(e) => {
            setQuestion(e.target.value);
          }}
        />
        <button
          type="submit"
          className="primary"
          disabled={ask.isPending || question.trim() === ''}
        >
          {t('advisor.ask')}
        </button>
      </form>
      <p className="muted small">{t('advisor.disclaimer')}</p>
    </div>
  );
}
