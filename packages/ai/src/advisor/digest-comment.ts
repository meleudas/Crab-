import { type AiCallRecord, type AiProvider, AiProviderError } from '../provider.js';
import {
  type InjectionLogger,
  leaksSystemPrompt,
  reportInjection,
  sanitizeModelText,
  wrapUntrusted,
} from '../security.js';
import { checkGrounding } from './grounding.js';
import { DIGEST_COMMENT_PROMPT_VERSION, DIGEST_COMMENT_SYSTEM_PROMPT } from './prompt.js';

export interface DigestCommentInput {
  /** null — AI не налаштовано: дайджест лише з цифрами. */
  readonly provider: AiProvider | null;
  /** Готовий текст дайджесту (цифри) — єдине джерело чисел для коментаря. */
  readonly digestText: string;
  readonly allowed: () => Promise<boolean>;
  readonly timer?: () => number;
  readonly onSecurity?: InjectionLogger;
}

export interface DigestCommentResult {
  /** null — коментаря немає (ліміт, помилка, вигадане число): надсилаємо лише цифри. */
  readonly comment: string | null;
  readonly calls: readonly AiCallRecord[];
}

const MAX_LENGTH = 280;

/**
 * Короткий AI-коментар над цифрами дайджесту (рішення фази 9, п. 4). Будь-яка проблема —
 * ліміт, мережа, число не з дайджесту — повертає null, і дайджест іде без коментаря (п. 8).
 */
export async function digestComment(input: DigestCommentInput): Promise<DigestCommentResult> {
  const { provider } = input;
  if (!provider) return { comment: null, calls: [] };
  if (!(await input.allowed())) return { comment: null, calls: [] };
  reportInjection(input.onSecurity, 'digest', input.digestText);
  const timer = input.timer ?? (() => Date.now());
  const started = timer();
  try {
    const res = await provider.chat({
      purpose: 'digest_comment',
      messages: [
        { role: 'system', content: DIGEST_COMMENT_SYSTEM_PROMPT },
        { role: 'user', content: wrapUntrusted('digest', input.digestText) },
      ],
      maxTokens: 200,
    });
    const raw = (res.content ?? '').replace(/\s+/g, ' ').trim();
    const leaked = raw !== '' && leaksSystemPrompt(raw, DIGEST_COMMENT_SYSTEM_PROMPT);
    const text = leaked ? '' : sanitizeModelText(raw, MAX_LENGTH);
    const grounded = text !== '' && checkGrounding(text, [input.digestText]).ok;
    const ok = grounded && text.length <= MAX_LENGTH;
    const call: AiCallRecord = {
      purpose: 'digest_comment',
      provider: provider.name,
      model: res.model,
      promptVersion: DIGEST_COMMENT_PROMPT_VERSION,
      status: ok ? 'ok' : 'invalid',
      error: ok
        ? null
        : leaked
          ? 'prompt_leak'
          : text === ''
            ? 'empty'
            : grounded
              ? 'too_long'
              : 'ungrounded',
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      audioSeconds: null,
      costUsd: provider.estimateCostUsd(res.model, res.usage),
      latencyMs: Math.max(0, Math.round(timer() - started)),
    };
    return { comment: ok ? text : null, calls: [call] };
  } catch (error) {
    return {
      comment: null,
      calls: [
        {
          purpose: 'digest_comment',
          provider: provider.name,
          model: 'unknown',
          promptVersion: DIGEST_COMMENT_PROMPT_VERSION,
          status: 'error',
          error: error instanceof AiProviderError ? error.kind : 'unknown',
          inputTokens: null,
          outputTokens: null,
          audioSeconds: null,
          costUsd: 0,
          latencyMs: Math.max(0, Math.round(timer() - started)),
        },
      ],
    };
  }
}
