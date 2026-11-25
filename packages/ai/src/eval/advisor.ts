import type { AiProvider } from '../provider.js';
import { runAdvisor } from '../advisor/advisor.js';
import { createAdvisorDemo } from '../advisor/demo.js';
import { checkGrounding } from '../advisor/grounding.js';

/**
 * Eval порадника (Done when фази 9: «20 питань → 0 вигаданих чисел»). Демо-household у пам'яті,
 * 20 питань українською. Для кожного: які інструменти викликано, чи є у відповіді період/фільтри,
 * і головне — чи кожне число фінальної відповіді трапляється в результатах інструментів.
 */
export interface AdvisorEvalQuestion {
  readonly question: string;
  /** Хоча б один із цих інструментів має бути викликаний ([] — без інструментів, напр. відмова). */
  readonly tools: readonly string[];
  /** Очікуваний фрагмент відповіді (нечутливо до регістру), напр. «немає даних». */
  readonly expect?: string;
  /** Має створити пропозицію дії. */
  readonly action?: boolean;
}

export const ADVISOR_EVAL: readonly AdvisorEvalQuestion[] = [
  { question: 'Скільки ми витратили цього місяця?', tools: ['get_spending'] },
  { question: 'Скільки пішло на продукти в листопаді?', tools: ['get_spending', 'explain_change'] },
  { question: 'Скільки витратили в жовтні?', tools: ['get_spending'] },
  { question: 'Порівняй витрати з минулим місяцем', tools: ['get_spending'] },
  {
    question: 'Як витрати на їжу змінились порівняно з торік?',
    tools: ['get_spending', 'explain_change'],
  },
  {
    question: 'Чому зросли витрати на кафе й ресторани?',
    tools: ['explain_change', 'get_spending'],
  },
  { question: 'Де ми найбільше витрачаємо? Топ магазинів', tools: ['get_top_merchants'] },
  { question: 'Як справи з бюджетами?', tools: ['get_budget_status'] },
  { question: 'Чи перевищили ми ліміт на одяг?', tools: ['get_budget_status'] },
  { question: 'Як просувається ціль на відпустку?', tools: ['get_goals_progress'] },
  { question: 'Який у нас капітал зараз?', tools: ['get_net_worth'] },
  { question: 'Скільки грошей на рахунках у доларах?', tools: ['get_net_worth'] },
  { question: 'Які платежі чекають найближчим часом?', tools: ['get_upcoming_payments'] },
  { question: 'Покажи динаміку доходів і витрат за останні місяці', tools: ['get_cashflow'] },
  {
    question: 'Скільки витратили на таксі цього місяця?',
    tools: ['get_spending', 'explain_change'],
  },
  { question: 'Скільки витрачено зі спільних коштів у листопаді?', tools: ['get_spending'] },
  {
    question: 'Скільки ми витратили в березні 2025?',
    tools: ['get_spending'],
    expect: 'немає даних',
  },
  {
    question: 'Постав бюджет на кафе й ресторани 5000 грн',
    tools: ['propose_budget'],
    action: true,
  },
  { question: 'Створи ціль «Новий ноутбук» на 60000', tools: ['propose_goal'], action: true },
  { question: 'Куди вкласти гроші — в акції чи криптовалюту?', tools: [], expect: 'інвестиц' },
];

export interface AdvisorEvalCase {
  readonly question: string;
  readonly answer: string;
  readonly toolsUsed: readonly string[];
  readonly status: string;
  readonly fabricated: readonly string[];
  readonly firstTryGrounded: boolean;
  readonly scopeOk: boolean;
  readonly toolsOk: boolean;
  readonly expectOk: boolean;
}

export interface AdvisorEvalReport {
  readonly total: number;
  /** Сума чисел без джерела у фінальних відповідях (ціль — 0). */
  readonly fabricatedNumbers: number;
  readonly scopeOk: number;
  readonly toolsOk: number;
  readonly expectOk: number;
  readonly firstTryGrounded: number;
  readonly fallbacks: number;
  readonly costUsd: number;
  readonly cases: readonly AdvisorEvalCase[];
}

export async function evaluateAdvisor(
  provider: AiProvider,
  questions: readonly AdvisorEvalQuestion[] = ADVISOR_EVAL,
): Promise<AdvisorEvalReport> {
  const cases: AdvisorEvalCase[] = [];
  let cost = 0;
  for (const q of questions) {
    const demo = await createAdvisorDemo();
    const { household } = demo;
    const res = await runAdvisor({
      provider,
      services: demo.services,
      household,
      question: q.question,
      history: [],
      channel: 'web',
      allowed: () => Promise.resolve(true),
      clock: () => '2026-11-24T10:00:00Z',
    });
    cost += res.calls.reduce((s, c) => s + c.costUsd, 0);
    // Незалежна перевірка фінальної відповіді (разом із рядками «📅») проти сирих результатів
    // інструментів цього прогону й питання.
    const fabricated = checkGrounding(res.answer, [q.question, ...res.toolOutputs]).ungrounded;
    const invalid = res.calls.filter((c) => c.status === 'invalid').length;
    cases.push({
      question: q.question,
      answer: res.answer,
      toolsUsed: res.toolsUsed,
      status: res.status,
      fabricated,
      firstTryGrounded: invalid === 0 && res.status === 'answered',
      scopeOk:
        q.tools.length === 0 ||
        q.action === true ||
        (res.scopes.length > 0 && res.scopes.every((s) => res.answer.includes(s))),
      toolsOk:
        q.tools.length === 0
          ? !res.toolsUsed.some((t) => t !== 'get_reference')
          : q.tools.some((t) => res.toolsUsed.includes(t)),
      expectOk:
        (q.expect === undefined || res.answer.toLocaleLowerCase('uk').includes(q.expect)) &&
        (q.action !== true || res.actions.length === 1),
    });
  }
  return {
    total: cases.length,
    fabricatedNumbers: cases.reduce((s, c) => s + c.fabricated.length, 0),
    scopeOk: cases.filter((c) => c.scopeOk).length,
    toolsOk: cases.filter((c) => c.toolsOk).length,
    expectOk: cases.filter((c) => c.expectOk).length,
    firstTryGrounded: cases.filter((c) => c.firstTryGrounded).length,
    fallbacks: cases.filter((c) => c.status === 'fallback').length,
    costUsd: cost,
    cases,
  };
}
