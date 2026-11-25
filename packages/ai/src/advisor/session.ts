import {
  ADVISOR_HISTORY,
  type AdvisorAction,
  type AdvisorChannel,
  type AdvisorMessage,
  type FinanceServices,
  type Household,
  type InstantInput,
} from '@crab/core';
import type { AiCallRecord, AiProvider } from '../provider.js';
import type { InjectionLogger } from '../security.js';
import { type AdvisorStatus, runAdvisor } from './advisor.js';

/** Один хід розмови, як його бачить UI (веб або Telegram). */
export interface AdvisorTurn {
  readonly question: AdvisorMessage;
  readonly answer: AdvisorMessage;
  readonly status: AdvisorStatus | 'disabled';
  readonly actions: readonly AdvisorAction[];
}

export interface AdvisorSessionDeps {
  /** null — AI не налаштовано (немає OPENROUTER_API_KEY). */
  readonly provider: AiProvider | null;
  readonly services: FinanceServices;
  readonly household: Household;
  readonly channel: AdvisorChannel;
  /** Запис у llm_calls (модель, токени, вартість, latency, версія промпту). */
  readonly recordCalls: (calls: readonly AiCallRecord[]) => Promise<void>;
  readonly clock?: () => InstantInput;
  readonly timer?: () => number;
  readonly onError?: (message: string, error: unknown) => void;
  readonly onSecurity?: InjectionLogger;
}

export const MAX_QUESTION_LENGTH = 1000;
export const ADVISOR_DISABLED_TEXT =
  'Порадник вимкнено: AI не налаштовано для цього застосунку (або денний ліміт household — 0).';

/**
 * Питання → відповідь з усім обвʼязуванням: історія (останні N повідомлень), спільний денний
 * ліміт AI household (рішення фази 9, п. 8: враховуємо й витрати поточного ходу), журнал викликів,
 * збереження питання й відповіді з періодом. Один код для Telegram і веб (Edge Function).
 */
export async function askAdvisor(deps: AdvisorSessionDeps, question: string): Promise<AdvisorTurn> {
  const { services, household, channel } = deps;
  const hid = household.id;
  const text = question.trim().slice(0, MAX_QUESTION_LENGTH);
  const history = await services.advisor.history(hid, ADVISOR_HISTORY);
  const userMessage = await services.advisor.record({
    householdId: hid,
    role: 'user',
    content: text,
    scope: null,
    channel,
  });

  let usage: { spentUsd: number; limitUsd: number } | null = null;
  try {
    usage = await services.households.aiUsage(hid);
  } catch (error) {
    deps.onError?.('ai usage check failed', error);
  }
  let spentThisTurn = 0;
  const disabled = !deps.provider || usage?.limitUsd === 0;
  if (disabled) {
    const answer = await services.advisor.record({
      householdId: hid,
      role: 'assistant',
      content: ADVISOR_DISABLED_TEXT,
      scope: null,
      channel,
    });
    return { question: userMessage, answer, status: 'disabled', actions: [] };
  }

  const res = await runAdvisor({
    provider: deps.provider,
    services,
    household,
    question: text,
    history,
    channel,
    // Збій перевірки ліміту не блокує (ліміт — захист від перевитрат, не безпеки).
    allowed: () =>
      Promise.resolve(usage === null || usage.spentUsd + spentThisTurn < usage.limitUsd),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.timer ? { timer: deps.timer } : {}),
    ...(deps.onSecurity ? { onSecurity: deps.onSecurity } : {}),
    onCall: (call) => {
      spentThisTurn += call.costUsd;
    },
  });
  try {
    await deps.recordCalls(res.calls);
  } catch (error) {
    deps.onError?.('llm_calls record failed', error);
  }
  const answer = await services.advisor.record({
    householdId: hid,
    role: 'assistant',
    content: res.answer,
    scope: res.scopes.length > 0 ? res.scopes.join('\n') : null,
    channel,
  });
  return { question: userMessage, answer, status: res.status, actions: res.actions };
}
