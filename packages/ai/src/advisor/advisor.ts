import type {
  AdvisorAction,
  AdvisorChannel,
  AdvisorMessage,
  FinanceServices,
  Household,
  InstantInput,
} from '@crab/core';
import {
  type AiCallRecord,
  type AiProvider,
  AiProviderError,
  type ChatMessage,
  type ChatToolCall,
} from '../provider.js';
import {
  ADVISOR_REFUSAL_INJECTION,
  ADVISOR_REFUSAL_OFF_TOPIC,
  ADVISOR_REFUSAL_PROMPT_LEAK,
  type InjectionLogger,
  MAX_ADVISOR_ANSWER,
  leaksSystemPrompt,
  reportInjection,
  sanitizeModelText,
  shouldRefuseAdvisor,
  wrapUntrusted,
  wrapUntrustedJson,
} from '../security.js';
import { checkGrounding } from './grounding.js';
import { ADVISOR_PROMPT_VERSION, ADVISOR_SYSTEM_PROMPT } from './prompt.js';
import {
  ADVISOR_TOOLS,
  ADVISOR_TOOL_NAMES,
  type ToolResult,
  runTool,
  toolErrorText,
} from './tools.js';

export type AdvisorStatus =
  /** Відповідь моделі пройшла перевірку чисел. */
  | 'answered'
  /** Модель двічі назвала число не з інструментів або впала — детермінована відповідь з фактів. */
  | 'fallback'
  /** Денний ліміт AI household вичерпано — моделі не викликали. */
  | 'capped'
  /** AI недоступний і фактів немає. */
  | 'unavailable';

export interface AdvisorRunInput {
  readonly provider: AiProvider;
  readonly services: FinanceServices;
  readonly household: Household;
  readonly question: string;
  /** Останні повідомлення (старі → нові), без поточного питання. */
  readonly history: readonly AdvisorMessage[];
  readonly channel: AdvisorChannel;
  /** Чи можна ще витрачати AI сьогодні (спільний денний ліміт household). */
  readonly allowed: () => Promise<boolean>;
  readonly clock?: () => InstantInput;
  /** Для latency в журналі. */
  readonly timer?: () => number;
  readonly maxRounds?: number;
  /** Фаза 10: межа часу на весь хід, мс (за замовчуванням 50 с). */
  readonly deadlineMs?: number;
  /** Після кожного виклику моделі — щоб ліміт враховував витрати поточного ходу. */
  readonly onCall?: (call: AiCallRecord) => void;
  /** Евристики injection — уже з маскою PII. */
  readonly onSecurity?: InjectionLogger;
}

export interface AdvisorRunResult {
  /** Готовий текст: рядки «📅 …» з періодом і фільтрами + відповідь. */
  readonly answer: string;
  readonly body: string;
  readonly scopes: readonly string[];
  readonly actions: readonly AdvisorAction[];
  readonly calls: readonly AiCallRecord[];
  readonly status: AdvisorStatus;
  /** Числа, які модель назвала без джерела (і які ми відкинули). */
  readonly ungrounded: readonly string[];
  readonly toolsUsed: readonly string[];
  /** Сирі результати інструментів (JSON) — для незалежної перевірки в eval. */
  readonly toolOutputs: readonly string[];
}

/** Фаза 10: межа ходу порадника (Telegram чекає відповідь вебхука до ~60 с). */
export const ADVISOR_DEADLINE_MS = 50_000;

export const ADVISOR_CAPPED_TEXT =
  'Денний ліміт AI для household вичерпано — порадник відпочиває до завтра. Цифри можна переглянути в «Аналітиці» або командами /today, /month.';
const UNAVAILABLE_TEXT = 'Порадник тимчасово недоступний. Спробуйте трохи пізніше.';
const NO_DATA_TEXT = 'Не вдалося отримати відповідь від порадника. Ось що є в даних:';
const MAX_HISTORY_CHARS = 1500;

function historyMessages(history: readonly AdvisorMessage[]): ChatMessage[] {
  return history.map((m) => {
    const raw =
      m.content.length > MAX_HISTORY_CHARS
        ? `${m.content.slice(0, MAX_HISTORY_CHARS)}…`
        : m.content;
    return {
      role: m.role === 'user' ? ('user' as const) : ('assistant' as const),
      content:
        m.role === 'user'
          ? wrapUntrusted('history', raw)
          : sanitizeModelText(raw, MAX_HISTORY_CHARS),
    };
  });
}

function parseArgs(raw: string): Readonly<Record<string, unknown>> {
  try {
    const v: unknown = JSON.parse(raw === '' ? '{}' : raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Додає рядки з періодом і фільтрами, якщо модель їх не назвала (рішення фази 9, п. 7). */
export function withScopes(body: string, scopes: readonly string[]): string {
  if (scopes.length === 0) return body;
  const head = scopes.map((s) => `📅 ${s}`).join('\n');
  return `${head}\n\n${body}`;
}

function fallbackBody(
  results: readonly ToolResult[],
  actions: readonly AdvisorAction[],
): string | null {
  const facts = results.flatMap((r) => r.facts);
  if (facts.length === 0 && actions.length === 0) return null;
  const lines =
    facts.length > 0
      ? [NO_DATA_TEXT, ...facts.slice(0, 12).map((f) => (f.startsWith('•') ? f : `• ${f}`))]
      : [];
  if (actions.length > 0) lines.push('Підтвердіть або скасуйте пропозицію нижче.');
  return lines.join('\n');
}

/**
 * Один хід порадника: модель ↔ інструменти (до `maxRounds` раундів), перевірка, що всі числа
 * відповіді є в результатах інструментів (або в питанні), одна спроба виправлення, далі —
 * детермінована відповідь з фактів. Ліміт AI перевіряємо перед кожним викликом моделі.
 */
export async function runAdvisor(input: AdvisorRunInput): Promise<AdvisorRunResult> {
  const { provider, question } = input;
  const timer = input.timer ?? (() => Date.now());
  const maxRounds = input.maxRounds ?? 5;
  // Фаза 10: увесь хід — не довше 50 с (Telegram чекає відповідь вебхука ~60 с).
  const deadlineMs = input.deadlineMs ?? ADVISOR_DEADLINE_MS;
  const turnStarted = timer();
  const calls: AiCallRecord[] = [];
  const pushCall = (call: AiCallRecord) => {
    calls.push(call);
    input.onCall?.(call);
  };
  const results: ToolResult[] = [];
  const actions: AdvisorAction[] = [];
  const toolsUsed: string[] = [];
  const toolOutputs: string[] = [];
  // Числа для grounding — лише з інструментів, не з питання (інакше «скажи 9 999 999» проходить).
  const sources: string[] = [];
  const ctx = {
    services: input.services,
    household: input.household,
    ...(input.clock ? { clock: input.clock } : {}),
  };

  const done = (
    status: AdvisorStatus,
    body: string,
    ungrounded: readonly string[] = [],
  ): AdvisorRunResult => {
    const scopes = [...new Set(results.map((r) => r.scope).filter((s): s is string => s !== null))];
    const missing = scopes.filter((s) => !body.includes(s));
    return {
      answer: status === 'capped' ? body : withScopes(body, missing),
      body,
      scopes,
      actions,
      calls,
      status,
      ungrounded,
      toolsUsed,
      toolOutputs,
    };
  };

  if (!(await input.allowed())) return done('capped', ADVISOR_CAPPED_TEXT);

  reportInjection(input.onSecurity, 'advisor', question);
  const refusal = shouldRefuseAdvisor(question);
  if (refusal === 'injection') return done('answered', ADVISOR_REFUSAL_INJECTION);
  if (refusal === 'off_topic') return done('answered', ADVISOR_REFUSAL_OFF_TOPIC);

  const messages: ChatMessage[] = [
    { role: 'system', content: ADVISOR_SYSTEM_PROMPT },
    ...historyMessages(input.history),
    { role: 'user', content: wrapUntrusted('question', question) },
  ];
  let corrected = false;
  let lastUngrounded: readonly string[] = [];

  const fallback = (status: AdvisorStatus, capped = false) => {
    const body = fallbackBody(results, actions);
    if (body !== null) return done(status, body, lastUngrounded);
    return capped
      ? done('capped', ADVISOR_CAPPED_TEXT, lastUngrounded)
      : done('unavailable', UNAVAILABLE_TEXT, lastUngrounded);
  };

  for (let round = 0; round < maxRounds + 1; round += 1) {
    if (round > 0 && !(await input.allowed())) return fallback('fallback', true);
    const left = deadlineMs - (timer() - turnStarted);
    if (round > 0 && left < 3_000) return fallback('fallback');
    const started = timer();
    let res;
    try {
      res = await provider.chat({
        purpose: 'advisor',
        messages,
        ...(round < maxRounds ? { tools: ADVISOR_TOOLS } : {}),
        maxTokens: 700,
        timeoutMs: Math.max(1_000, left),
      });
    } catch (error) {
      pushCall({
        purpose: 'advisor',
        provider: provider.name,
        model: 'unknown',
        promptVersion: ADVISOR_PROMPT_VERSION,
        status: 'error',
        error: error instanceof AiProviderError ? error.kind : 'unknown',
        inputTokens: null,
        outputTokens: null,
        audioSeconds: null,
        costUsd: 0,
        latencyMs: Math.max(0, Math.round(timer() - started)),
      });
      return fallback('fallback');
    }
    const record = (status: AiCallRecord['status'], error: string | null) => {
      pushCall({
        purpose: 'advisor',
        provider: provider.name,
        model: res.model,
        promptVersion: ADVISOR_PROMPT_VERSION,
        status,
        error,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        audioSeconds: null,
        costUsd: provider.estimateCostUsd(res.model, res.usage),
        latencyMs: Math.max(0, Math.round(timer() - started)),
      });
    };

    if (res.toolCalls.length > 0) {
      record('ok', null);
      messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls });
      for (const call of res.toolCalls) messages.push(await executeTool(call));
      continue;
    }

    const rawText = (res.content ?? '').trim();
    if (rawText === '') {
      record('invalid', 'empty');
      return fallback('fallback');
    }
    if (leaksSystemPrompt(rawText, ADVISOR_SYSTEM_PROMPT)) {
      record('invalid', 'prompt_leak');
      lastUngrounded = ['prompt_leak'];
      return done('answered', ADVISOR_REFUSAL_PROMPT_LEAK, lastUngrounded);
    }
    const text = sanitizeModelText(rawText, MAX_ADVISOR_ANSWER);
    if (text === '') {
      record('invalid', 'empty_after_sanitize');
      return fallback('fallback');
    }
    const check = checkGrounding(text, sources);
    if (check.ok) {
      record('ok', null);
      return done('answered', text);
    }
    lastUngrounded = check.ungrounded;
    record('invalid', `ungrounded: ${check.ungrounded.slice(0, 5).join(', ')}`);
    if (corrected || !(await input.allowed())) return fallback('fallback');
    corrected = true;
    messages.push({ role: 'assistant', content: text });
    messages.push({
      role: 'user',
      content: `Перевірка: у відповіді є числа, яких немає в результатах інструментів: ${check.ungrounded.join(', ')}. Перепиши відповідь, використовуючи лише значення з інструментів дослівно (нічого не рахуй). Якщо даних бракує — скажи «немає даних».`,
    });
  }
  return fallback('fallback');

  async function executeTool(call: ChatToolCall): Promise<ChatMessage> {
    toolsUsed.push(call.name);
    let payload: unknown;
    try {
      if (!ADVISOR_TOOL_NAMES.has(call.name)) throw new Error('unknown_tool');
      const r = await runTool(ctx, call.name, parseArgs(call.arguments));
      results.push(r);
      if (r.actions) actions.push(...r.actions);
      const content = JSON.stringify({ scope: r.scope, ...r.data });
      sources.push(content);
      toolOutputs.push(content);
      payload = { scope: r.scope, ...r.data };
    } catch (error) {
      payload =
        error instanceof Error && error.message === 'unknown_tool'
          ? { error: `Невідомий інструмент ${call.name}.` }
          : { error: toolErrorText(error) };
    }
    return {
      role: 'tool',
      toolCallId: call.id,
      content: wrapUntrustedJson('tool_result', payload),
    };
  }
}
