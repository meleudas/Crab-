/**
 * AI gateway (SPEC §6.3): ядро й бот працюють лише з цим інтерфейсом, провайдер змінний.
 * Реалізації: OpenRouter (`openrouter.ts`) і тестовий двійник (`fake.ts`).
 */

export type AiPurpose =
  | 'parse_entry'
  | 'transcribe'
  | 'parse_receipt'
  /** Фаза 9: AI-порадник (function calling). */
  | 'advisor'
  /** Фаза 9: короткий AI-коментар над цифрами дайджесту. */
  | 'digest_comment';

export interface AiUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Вартість від провайдера (OpenRouter `usage.cost`), якщо є. */
  readonly costUsd?: number;
}

export interface JsonCompletionRequest {
  readonly purpose: AiPurpose;
  readonly system: string;
  readonly user: string;
  /** Назва і JSON Schema відповіді (structured output). */
  readonly schemaName: string;
  readonly schema: Readonly<Record<string, unknown>>;
  /** Зображення (фото чека, фаза 6) — тоді провайдер бере vision-модель. */
  readonly images?: readonly AiImage[];
  /** Фаза 10: таймаут цієї спроби, мс (ставить обгортка повторів — у межах бюджету виклику). */
  readonly timeoutMs?: number;
}

export interface AiImage {
  readonly data: Uint8Array;
  /** image/jpeg, image/png, image/webp */
  readonly mimeType: string;
}

export interface JsonCompletion {
  /** Сирий текст відповіді моделі (JSON, який ще треба провалідувати). */
  readonly content: string;
  readonly model: string;
  readonly usage: AiUsage;
}

export interface TranscriptionRequest {
  readonly audio: Uint8Array;
  readonly mimeType: string;
  readonly fileName: string;
  /** ISO-639-1, напр. 'uk'. */
  readonly language?: string;
  /** Підказка моделі: словник (назви рахунків, категорій). */
  readonly prompt?: string;
  /** Тривалість (з Telegram) — для обліку вартості. */
  readonly durationSec?: number;
  /** Фаза 10: таймаут цієї спроби, мс. */
  readonly timeoutMs?: number;
}

export interface Transcription {
  readonly text: string;
  readonly model: string;
  readonly usage?: AiUsage;
}

/** Виклик інструмента, який запросила модель (Chat Completions tool_calls). */
export interface ChatToolCall {
  readonly id: string;
  readonly name: string;
  /** JSON-рядок аргументів (ще не провалідований). */
  readonly arguments: string;
}

export type ChatMessage =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string | null;
      readonly toolCalls?: readonly ChatToolCall[];
    }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly content: string };

export interface ChatTool {
  readonly name: string;
  readonly description: string;
  /** JSON Schema параметрів. */
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface ChatRequest {
  readonly purpose: AiPurpose;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ChatTool[];
  /** Обмеження довжини відповіді (токени). */
  readonly maxTokens?: number;
  /** Фаза 10: таймаут цієї спроби, мс. */
  readonly timeoutMs?: number;
}

export interface ChatCompletion {
  /** Текст відповіді (null, якщо модель лише викликає інструменти). */
  readonly content: string | null;
  readonly toolCalls: readonly ChatToolCall[];
  readonly model: string;
  readonly usage: AiUsage;
}

export interface AiProvider {
  /** Назва для журналу llm_calls: 'openrouter', 'fake', … */
  readonly name: string;
  completeJson(request: JsonCompletionRequest): Promise<JsonCompletion>;
  transcribe(request: TranscriptionRequest): Promise<Transcription>;
  /**
   * Фаза 9: діалог з інструментами (порадник, коментар дайджесту). Окрема, сильніша модель
   * (`AI_ADVISOR_MODEL`). Модель не має доступу до БД — лише до описаних інструментів.
   */
  chat(request: ChatRequest): Promise<ChatCompletion>;
  /** Оцінка вартості виклику в USD (для llm_calls і ліміту витрат). */
  estimateCostUsd(
    model: string,
    usage: Partial<AiUsage> & { readonly audioSeconds?: number },
  ): number;
}

export type AiErrorKind = 'unavailable' | 'rate_limited' | 'bad_request' | 'auth' | 'timeout';

/** Помилка провайдера: мережа, 5xx, 429, таймаут, невірний ключ. */
export class AiProviderError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly status?: number,
    /** Фаза 10: скільки чекати перед повтором (заголовок Retry-After), мс. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

export type AiCallStatus = 'ok' | 'invalid' | 'error';

/** Запис для журналу llm_calls (SPEC M10: модель, токени, вартість, latency, версія промпту). */
export interface AiCallRecord {
  readonly purpose: AiPurpose;
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string | null;
  readonly status: AiCallStatus;
  readonly error: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly audioSeconds: number | null;
  readonly costUsd: number;
  readonly latencyMs: number;
}
