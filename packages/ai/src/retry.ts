// Фаза 10 (рішення 65): повтори викликів моделі з експоненційною затримкою і повним jitter.
// Обмежено бюджетом часу на виклик (Telegram чекає відповідь вебхука до ~60 с, Edge Function має
// свій ліміт), тож кожна спроба отримує таймаут «скільки лишилось», а повтор не стартує, якщо часу
// замало. Після останньої спроби помилка йде далі — і кожен потік уже має мʼякий запасний варіант
// (правила замість AI-розбору, «не вдалося розпізнати», відповідь порадника з фактів, дайджест
// лише з цифрами).
import {
  type AiErrorKind,
  type AiProvider,
  AiProviderError,
  type ChatRequest,
  type JsonCompletionRequest,
  type TranscriptionRequest,
} from './provider.js';

/** Тимчасові збої, які має сенс повторити. auth / bad_request — ні. */
export const RETRYABLE_ERRORS: readonly AiErrorKind[] = ['unavailable', 'rate_limited', 'timeout'];

export type RetryOperation = 'json' | 'vision' | 'transcribe' | 'chat';

export interface RetryInfo {
  readonly operation: RetryOperation;
  readonly purpose: string;
  /** Номер спроби, що впала (1 — перша). */
  readonly attempt: number;
  readonly delayMs: number;
  readonly error: AiProviderError;
}

export interface RetryOptions {
  /** Усього спроб (за замовчуванням 3). */
  readonly maxAttempts?: number;
  /** База експоненти (500 мс → 0–500, 0–1000, 0–2000 …). */
  readonly baseDelayMs?: number;
  /** Стеля однієї затримки. */
  readonly maxDelayMs?: number;
  /** Бюджет одного виклику разом зі спробами й паузами, мс. */
  readonly budgetMs?: Partial<Record<RetryOperation, number>>;
  /** Таймаут однієї спроби, мс (не більше залишку бюджету). */
  readonly attemptTimeoutMs?: Partial<Record<RetryOperation, number>>;
  /** Не починати спробу, якщо лишилось менше (мс). */
  readonly minAttemptMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly now?: () => number;
  readonly onRetry?: (info: RetryInfo) => void;
}

/**
 * Бюджети за замовчуванням: текст — 25 с, порадник — 30 с на виклик (хід порадника ще обмежено
 * 50 с у runAdvisor), голос — 30 с, фото чека — 55 с (vision повільний: повтор лише після швидкого
 * збою на кшталт 429/503). Усе вкладається у 60 с Telegram.
 */
export const DEFAULT_RETRY_BUDGET_MS: Readonly<Record<RetryOperation, number>> = {
  json: 25_000,
  chat: 30_000,
  transcribe: 30_000,
  vision: 55_000,
};
export const DEFAULT_ATTEMPT_TIMEOUT_MS: Readonly<Record<RetryOperation, number>> = {
  json: 15_000,
  chat: 20_000,
  transcribe: 20_000,
  vision: 45_000,
};

/** Повний jitter: випадкова затримка в [0, min(max, base·2^(n-1))]. */
export function backoffDelay(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number,
): number {
  const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * cap);
}

function asProviderError(error: unknown): AiProviderError | null {
  return error instanceof AiProviderError ? error : null;
}

/** Обгортка провайдера: ті самі методи, але з повторами тимчасових збоїв у межах бюджету. */
export function withRetry(provider: AiProvider, options: RetryOptions = {}): AiProvider {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const base = options.baseDelayMs ?? 500;
  const maxDelay = options.maxDelayMs ?? 8_000;
  const minAttempt = options.minAttemptMs ?? 3_000;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const clock = options.now ?? Date.now;

  async function run<R>(
    operation: RetryOperation,
    purpose: string,
    call: (timeoutMs: number) => Promise<R>,
    /** Таймаут, який задав сам викликач (напр. залишок ходу порадника), — стеля бюджету. */
    cap?: number,
  ): Promise<R> {
    const budget = Math.min(
      options.budgetMs?.[operation] ?? DEFAULT_RETRY_BUDGET_MS[operation],
      cap ?? Number.POSITIVE_INFINITY,
    );
    const perAttempt =
      options.attemptTimeoutMs?.[operation] ?? DEFAULT_ATTEMPT_TIMEOUT_MS[operation];
    const started = clock();
    for (let attempt = 1; ; attempt++) {
      const left = budget - (clock() - started);
      try {
        return await call(Math.max(1_000, Math.min(perAttempt, left)));
      } catch (error) {
        const e = asProviderError(error);
        if (!e || !RETRYABLE_ERRORS.includes(e.kind) || attempt >= maxAttempts) throw error;
        const delayMs = Math.max(
          backoffDelay(attempt, base, maxDelay, random),
          e.retryAfterMs ?? 0,
        );
        const remaining = budget - (clock() - started) - delayMs;
        if (remaining < minAttempt) throw error; // часу на ще одну спробу немає → fallback
        options.onRetry?.({ operation, purpose, attempt, delayMs, error: e });
        await sleep(delayMs);
      }
    }
  }

  return {
    name: provider.name,
    estimateCostUsd: (model, usage) => provider.estimateCostUsd(model, usage),
    completeJson: (request: JsonCompletionRequest) =>
      run(
        request.images && request.images.length > 0 ? 'vision' : 'json',
        request.purpose,
        (timeoutMs) => provider.completeJson({ ...request, timeoutMs }),
        request.timeoutMs,
      ),
    transcribe: (request: TranscriptionRequest) =>
      run(
        'transcribe',
        'transcribe',
        (timeoutMs) => provider.transcribe({ ...request, timeoutMs }),
        request.timeoutMs,
      ),
    chat: (request: ChatRequest) =>
      run(
        'chat',
        request.purpose,
        (timeoutMs) => provider.chat({ ...request, timeoutMs }),
        request.timeoutMs,
      ),
  };
}

/**
 * Фаза 10: провайдер, що перед першим викликом перевіряє дозвіл (ліміт частоти household).
 * Перевірка — лише якщо модель справді потрібна (простий запис «кава 65» її не кличе).
 * Відмова → AiProviderError('rate_limited'), і потік іде своїм запасним шляхом (правила).
 */
export function gateProvider(provider: AiProvider, check: () => Promise<boolean>): AiProvider {
  let decision: Promise<boolean> | null = null;
  const pass = async () => {
    decision ??= check();
    if (!(await decision))
      throw new AiProviderError('rate_limited', 'household rate limit (phase 10)');
  };
  return {
    name: provider.name,
    estimateCostUsd: (model, usage) => provider.estimateCostUsd(model, usage),
    completeJson: async (request) => {
      await pass();
      return provider.completeJson(request);
    },
    transcribe: async (request) => {
      await pass();
      return provider.transcribe(request);
    },
    chat: async (request) => {
      await pass();
      return provider.chat(request);
    },
  };
}
