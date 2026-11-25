import { openAiCostUsd } from './pricing.js';
import {
  type AiProvider,
  AiProviderError,
  type ChatCompletion,
  type JsonCompletion,
  type Transcription,
} from './provider.js';

export interface OpenAiConfig {
  readonly apiKey: string;
  /** Дешева модель для парсингу (SPEC M10). */
  readonly parseModel?: string;
  readonly transcribeModel?: string;
  /** Vision-модель для чеків (фаза 6). */
  readonly receiptModel?: string;
  /** Сильніша модель для порадника й коментаря дайджесту (фаза 9, `OPENAI_ADVISOR_MODEL`). */
  readonly advisorModel?: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export const OPENAI_DEFAULT_PARSE_MODEL = 'gpt-4o-mini';
export const OPENAI_DEFAULT_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';
export const OPENAI_DEFAULT_RECEIPT_MODEL = 'gpt-4.1-mini';
export const OPENAI_DEFAULT_ADVISOR_MODEL = 'gpt-4.1';

/** base64 без Buffer (Node і Deno однаково). */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Retry-After: секунди або `retry-after-ms` (OpenAI) → мс; невідомо — undefined. */
export function retryAfterMs(headers: Headers): number | undefined {
  const ms = Number(headers.get('retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const sec = Number(headers.get('retry-after'));
  if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  return undefined;
}

function errorFor(status: number, body: string, headers?: Headers): AiProviderError {
  const detail = body.slice(0, 200);
  const after = headers ? retryAfterMs(headers) : undefined;
  if (status === 401 || status === 403)
    return new AiProviderError('auth', `OpenAI ${String(status)}`, status);
  if (status === 429)
    return new AiProviderError('rate_limited', `OpenAI 429: ${detail}`, status, after);
  if (status >= 500)
    return new AiProviderError('unavailable', `OpenAI ${String(status)}`, status, after);
  return new AiProviderError('bad_request', `OpenAI ${String(status)}: ${detail}`, status);
}

/**
 * OpenAI через fetch (без SDK — працює однаково в Node і в Deno/Edge Functions).
 * Парсинг: Chat Completions зі structured output (json_schema, strict), temperature 0.
 * Голос: Audio Transcriptions (за замовчуванням gpt-4o-mini-transcribe), мова — українська.
 */
export function createOpenAiProvider(config: OpenAiConfig): AiProvider {
  const doFetch = config.fetch ?? fetch;
  const base = (config.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  const parseModel = config.parseModel ?? OPENAI_DEFAULT_PARSE_MODEL;
  const transcribeModel = config.transcribeModel ?? OPENAI_DEFAULT_TRANSCRIBE_MODEL;
  const receiptModel = config.receiptModel ?? OPENAI_DEFAULT_RECEIPT_MODEL;
  const advisorModel = config.advisorModel ?? OPENAI_DEFAULT_ADVISOR_MODEL;
  const timeoutMs = config.timeoutMs ?? 20_000;

  async function post(
    path: string,
    body: string | FormData,
    json: boolean,
    timeout = timeoutMs,
  ): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          ...(json ? { 'content-type': 'application/json' } : {}),
        },
        body,
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      throw new AiProviderError(
        isTimeout ? 'timeout' : 'unavailable',
        isTimeout ? 'OpenAI timeout' : `OpenAI network error: ${String(error)}`,
      );
    }
    const text = await res.text();
    if (!res.ok) throw errorFor(res.status, text, res.headers);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AiProviderError('unavailable', 'OpenAI returned non-JSON body');
    }
  }

  return {
    name: 'openai',
    estimateCostUsd: (model, usage) => openAiCostUsd(model, usage),

    async completeJson(request): Promise<JsonCompletion> {
      const images = request.images ?? [];
      const model = images.length > 0 ? receiptModel : parseModel;
      const userContent =
        images.length === 0
          ? request.user
          : [
              { type: 'text', text: request.user },
              ...images.map((img) => ({
                type: 'image_url',
                image_url: {
                  url: `data:${img.mimeType};base64,${toBase64(img.data)}`,
                  detail: 'high',
                },
              })),
            ];
      const data = (await post(
        '/chat/completions',
        JSON.stringify({
          model,
          temperature: 0,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: userContent },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: { name: request.schemaName, strict: true, schema: request.schema },
          },
        }),
        true,
        request.timeoutMs ?? (images.length > 0 ? Math.max(timeoutMs, 45_000) : timeoutMs),
      )) as {
        model?: string;
        choices?: { message?: { content?: string | null; refusal?: string | null } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const message = data.choices?.[0]?.message;
      return {
        content: message?.content ?? '',
        model: data.model ?? model,
        usage: {
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
        },
      };
    },

    async chat(request): Promise<ChatCompletion> {
      const messages = request.messages.map((m) => {
        switch (m.role) {
          case 'tool':
            return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
          case 'assistant':
            return {
              role: 'assistant',
              content: m.content,
              ...(m.toolCalls && m.toolCalls.length > 0
                ? {
                    tool_calls: m.toolCalls.map((c) => ({
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: c.arguments },
                    })),
                  }
                : {}),
            };
          default:
            return { role: m.role, content: m.content };
        }
      });
      const tools = request.tools ?? [];
      const data = (await post(
        '/chat/completions',
        JSON.stringify({
          model: advisorModel,
          temperature: 0.2,
          messages,
          ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
          ...(tools.length > 0
            ? {
                tools: tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
                tool_choice: 'auto',
                parallel_tool_calls: true,
              }
            : {}),
        }),
        true,
        request.timeoutMs ?? Math.max(timeoutMs, 25_000),
      )) as {
        model?: string;
        choices?: {
          message?: {
            content?: string | null;
            tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
          };
        }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const message = data.choices?.[0]?.message;
      return {
        content: message?.content ?? null,
        toolCalls: (message?.tool_calls ?? []).map((c, i) => ({
          id: c.id ?? `call_${String(i)}`,
          name: c.function?.name ?? '',
          arguments: c.function?.arguments ?? '{}',
        })),
        model: data.model ?? advisorModel,
        usage: {
          inputTokens: data.usage?.prompt_tokens ?? 0,
          outputTokens: data.usage?.completion_tokens ?? 0,
        },
      };
    },

    async transcribe(request): Promise<Transcription> {
      const form = new FormData();
      const bytes = new Uint8Array(request.audio); // копія з власним ArrayBuffer
      form.append('file', new Blob([bytes], { type: request.mimeType }), request.fileName);
      form.append('model', transcribeModel);
      form.append('response_format', 'json');
      if (request.language) form.append('language', request.language);
      if (request.prompt) form.append('prompt', request.prompt);
      const data = (await post('/audio/transcriptions', form, false, request.timeoutMs)) as {
        text?: string;
      };
      return { text: (data.text ?? '').trim(), model: transcribeModel };
    },
  };
}
