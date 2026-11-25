import { openAiCostUsd } from './pricing.js';
import {
  type AiProvider,
  AiProviderError,
  type JsonCompletion,
  type Transcription,
} from './provider.js';

export interface OpenAiConfig {
  readonly apiKey: string;
  /** Дешева модель для парсингу (SPEC M10). */
  readonly parseModel?: string;
  readonly transcribeModel?: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export const OPENAI_DEFAULT_PARSE_MODEL = 'gpt-4o-mini';
export const OPENAI_DEFAULT_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';

function errorFor(status: number, body: string): AiProviderError {
  const detail = body.slice(0, 200);
  if (status === 401 || status === 403)
    return new AiProviderError('auth', `OpenAI ${String(status)}`, status);
  if (status === 429) return new AiProviderError('rate_limited', `OpenAI 429: ${detail}`, status);
  if (status >= 500) return new AiProviderError('unavailable', `OpenAI ${String(status)}`, status);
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
  const timeoutMs = config.timeoutMs ?? 20_000;

  async function post(path: string, body: string | FormData, json: boolean): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          ...(json ? { 'content-type': 'application/json' } : {}),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timeout = error instanceof Error && error.name === 'TimeoutError';
      throw new AiProviderError(
        timeout ? 'timeout' : 'unavailable',
        timeout ? 'OpenAI timeout' : `OpenAI network error: ${String(error)}`,
      );
    }
    const text = await res.text();
    if (!res.ok) throw errorFor(res.status, text);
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
      const data = (await post(
        '/chat/completions',
        JSON.stringify({
          model: parseModel,
          temperature: 0,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: { name: request.schemaName, strict: true, schema: request.schema },
          },
        }),
        true,
      )) as {
        model?: string;
        choices?: { message?: { content?: string | null; refusal?: string | null } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const message = data.choices?.[0]?.message;
      return {
        content: message?.content ?? '',
        model: data.model ?? parseModel,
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
      const data = (await post('/audio/transcriptions', form, false)) as { text?: string };
      return { text: (data.text ?? '').trim(), model: transcribeModel };
    },
  };
}
