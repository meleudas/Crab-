import {
  type AiProvider,
  AiProviderError,
  type ChatCompletion,
  type ChatRequest,
  type JsonCompletionRequest,
  type TranscriptionRequest,
} from './provider.js';

type Reply = string | AiProviderError | ((request: JsonCompletionRequest) => string);

/** Відповідь у діалозі: текст, виклики інструментів або помилка. */
export type FakeChatReply =
  | string
  | AiProviderError
  | Omit<ChatCompletion, 'model' | 'usage'>
  | ((request: ChatRequest) => string | Omit<ChatCompletion, 'model' | 'usage'>);

/**
 * Тестовий двійник провайдера: відповіді задаються чергою або функцією; усі запити записуються.
 * Реального ключа не потрібно.
 */
export function createFakeAiProvider(
  options: {
    /** Відповіді completeJson по черзі; функція — для «розумних» відповідей за запитом. */
    replies?: Reply[];
    /** Відповідь за замовчуванням, коли черга порожня. */
    fallback?: Reply;
    /** Розпізнаний текст голосового (або помилка). */
    transcripts?: (string | AiProviderError)[];
    /** Фаза 9: відповіді chat() по черзі (або функція — «скриптова модель»). */
    chatReplies?: FakeChatReply[];
    chatFallback?: FakeChatReply;
    /** Токени кожної відповіді (вартість = токени / 1 млн $) — для тестів денного ліміту. */
    usage?: { inputTokens: number; outputTokens: number };
  } = {},
): AiProvider & {
  readonly requests: JsonCompletionRequest[];
  readonly audio: TranscriptionRequest[];
  readonly chats: ChatRequest[];
  pushChat(...replies: FakeChatReply[]): void;
  push(...replies: Reply[]): void;
  pushTranscript(...items: (string | AiProviderError)[]): void;
} {
  const replies = [...(options.replies ?? [])];
  const transcripts = [...(options.transcripts ?? [])];
  const requests: JsonCompletionRequest[] = [];
  const audio: TranscriptionRequest[] = [];
  const chatReplies = [...(options.chatReplies ?? [])];
  const chats: ChatRequest[] = [];
  return {
    name: 'fake',
    requests,
    audio,
    chats,
    pushChat: (...r) => chatReplies.push(...r),
    chat(request) {
      chats.push(request);
      const next = chatReplies.shift() ?? options.chatFallback;
      if (next === undefined)
        return Promise.reject(new AiProviderError('unavailable', 'fake: no chat reply'));
      if (next instanceof AiProviderError) return Promise.reject(next);
      const value = typeof next === 'function' ? next(request) : next;
      const body = typeof value === 'string' ? { content: value, toolCalls: [] } : value;
      return Promise.resolve({
        ...body,
        model: 'fake-advisor',
        usage: options.usage ?? { inputTokens: 400, outputTokens: 120 },
      });
    },
    push: (...r) => replies.push(...r),
    pushTranscript: (...t) => transcripts.push(...t),
    estimateCostUsd: (_model, usage) =>
      ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)) / 1_000_000 +
      (usage.audioSeconds ?? 0) / 10_000,
    completeJson(request) {
      requests.push(request);
      const next = replies.shift() ?? options.fallback;
      if (next === undefined)
        return Promise.reject(new AiProviderError('unavailable', 'fake: no reply'));
      if (next instanceof AiProviderError) return Promise.reject(next);
      const content = typeof next === 'function' ? next(request) : next;
      return Promise.resolve({
        content,
        model: 'fake-parse',
        usage: options.usage ?? { inputTokens: 100, outputTokens: 30 },
      });
    },
    transcribe(request) {
      audio.push(request);
      const next = transcripts.shift();
      if (next === undefined)
        return Promise.reject(new AiProviderError('unavailable', 'fake: no transcript'));
      if (next instanceof AiProviderError) return Promise.reject(next);
      return Promise.resolve({ text: next, model: 'fake-transcribe' });
    },
  };
}
