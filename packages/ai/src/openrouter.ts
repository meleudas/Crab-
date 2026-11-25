import { estimateAiCostUsd } from './pricing.js';
import {
  type AiProvider,
  type AiUsage,
  AiProviderError,
  type ChatCompletion,
  type JsonCompletion,
  type Transcription,
} from './provider.js';

export interface OpenRouterConfig {
  readonly apiKey: string;
  /** Дешева модель для парсингу тексту. */
  readonly parseModel?: string;
  /** Multimodal-модель для голосу (chat completions + input_audio). */
  readonly voiceModel?: string;
  readonly transcribeModel?: string;
  /** Vision-модель для чеків. */
  readonly visionModel?: string;
  readonly receiptModel?: string;
  /** Сильніша модель для порадника й коментаря дайджесту (`AI_ADVISOR_MODEL`). */
  readonly advisorModel?: string;
  /** Базовий URL API (за замовчуванням https://openrouter.ai/api/v1). */
  readonly baseUrl?: string;
  /** HTTP-Referer для атрибуції додатка на OpenRouter. */
  readonly siteUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_APP_TITLE = 'Crab';
export const OPENROUTER_DEFAULT_SITE_URL = 'https://github.com/meleudas/Crab-';

/** Найдешевші моделі, що пройшли живий прогін 25.11.2026 (див. SPEC §13 п. 72). */
export const OPENROUTER_DEFAULT_PARSE_MODEL = 'upstage/solar-mini-4-5';
export const OPENROUTER_DEFAULT_VISION_MODEL = 'google/gemma-3-12b-it';
export const OPENROUTER_DEFAULT_ADVISOR_MODEL = 'mistralai/mistral-nemo';
/** Найдешевша задокументована multimodal-модель з audio input; живий голос не перевірено (OpenRouter 402, баланс < $0.50). */
export const OPENROUTER_DEFAULT_VOICE_MODEL = 'google/gemini-2.5-flash-lite';

export const OPENAI_DEFAULT_PARSE_MODEL = OPENROUTER_DEFAULT_PARSE_MODEL;
export const OPENAI_DEFAULT_RECEIPT_MODEL = OPENROUTER_DEFAULT_VISION_MODEL;
export const OPENAI_DEFAULT_ADVISOR_MODEL = OPENROUTER_DEFAULT_ADVISOR_MODEL;
export const OPENAI_DEFAULT_TRANSCRIBE_MODEL = OPENROUTER_DEFAULT_VOICE_MODEL;

/** base64 без Buffer (Node і Deno однаково). */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** MIME / розширення файлу → поле `input_audio.format` у Chat Completions. */
export function audioFormat(mimeType: string, fileName?: string): string {
  const mime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  const name = (fileName ?? '').toLowerCase();
  const byMime: Record<string, string> = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/wav': 'wav',
    'audio/wave': 'wav',
    'audio/x-wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/opus': 'ogg',
    'audio/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/m4a': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/aac': 'aac',
    'audio/flac': 'flac',
    'audio/x-flac': 'flac',
    'audio/aiff': 'aiff',
    'audio/x-aiff': 'aiff',
  };
  if (byMime[mime]) return byMime[mime];
  const ext = /\.([a-z0-9]+)$/.exec(name)?.[1];
  if (ext === 'oga' || ext === 'opus') return 'ogg';
  if (ext) return ext;
  if (mime.includes('ogg')) return 'ogg';
  return 'wav';
}

/**
 * Витягує JSON з відповіді моделі: огорожі ```json, текст довкола об'єкта,
 * або сирий рядок — щоб structured output працював і без json_schema.
 */
export function extractJsonText(content: string): string {
  const trimmed = content.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) return fence[1].trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed;
  const start = trimmed.search(/[{[]/);
  if (start < 0) return trimmed;
  const open = trimmed[start];
  const close = open === '{' ? '}' : ']';
  const end = trimmed.lastIndexOf(close);
  if (end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

function messageText(message?: { content?: unknown; refusal?: string | null }): string {
  if (!message) return '';
  const c = message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          const text = (part as { text?: unknown }).text;
          return typeof text === 'string' ? text : '';
        }
        return '';
      })
      .join('');
  }
  return message.refusal ?? '';
}

export function usageFromResponse(usage?: {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
}): AiUsage {
  const cost = usage?.cost;
  return {
    inputTokens: usage?.prompt_tokens ?? 0,
    outputTokens: usage?.completion_tokens ?? 0,
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
  };
}

/** Retry-After: секунди або `retry-after-ms` → мс; невідомо — undefined. */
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
    return new AiProviderError('auth', `OpenRouter ${String(status)}`, status);
  if (status === 429)
    return new AiProviderError('rate_limited', `OpenRouter 429: ${detail}`, status, after);
  if (status >= 500)
    return new AiProviderError('unavailable', `OpenRouter ${String(status)}`, status, after);
  return new AiProviderError('bad_request', `OpenRouter ${String(status)}: ${detail}`, status);
}

function isStructuredOutputRejected(error: AiProviderError): boolean {
  if (error.kind !== 'bad_request') return false;
  const m = error.message.toLowerCase();
  return /response_format|json_schema|structured(\s+outputs?)?/.test(m);
}

interface ChatResponse {
  model?: string;
  choices?: {
    message?: {
      content?: unknown;
      refusal?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}

/**
 * OpenRouter через fetch (без SDK — працює однаково в Node і в Deno/Edge Functions).
 * Парсинг і чеки: Chat Completions зі structured output (json_schema, strict), temperature 0;
 * якщо провайдер схему відхиляє — повтор з json_object, далі без формату, і витяг JSON з тексту.
 * Голос: Chat Completions з `input_audio` (за замовчуванням google/gemini-2.5-flash-lite).
 * Вартість: `usage: { include: true }` і `usage.cost` відповіді, інакше запасна таблиця.
 */
export function createOpenRouterProvider(config: OpenRouterConfig): AiProvider {
  const doFetch = config.fetch ?? fetch;
  const base = (config.baseUrl ?? OPENROUTER_DEFAULT_BASE_URL).replace(/\/$/, '');
  const parseModel = config.parseModel ?? OPENROUTER_DEFAULT_PARSE_MODEL;
  const voiceModel = config.voiceModel ?? config.transcribeModel ?? OPENROUTER_DEFAULT_VOICE_MODEL;
  const visionModel = config.visionModel ?? config.receiptModel ?? OPENROUTER_DEFAULT_VISION_MODEL;
  const advisorModel = config.advisorModel ?? OPENROUTER_DEFAULT_ADVISOR_MODEL;
  const timeoutMs = config.timeoutMs ?? 20_000;
  const siteUrl = config.siteUrl ?? OPENROUTER_DEFAULT_SITE_URL;

  async function postJson(path: string, body: unknown, timeout = timeoutMs): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          'content-type': 'application/json',
          'HTTP-Referer': siteUrl,
          'X-Title': OPENROUTER_APP_TITLE,
          'X-OpenRouter-Title': OPENROUTER_APP_TITLE,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      throw new AiProviderError(
        isTimeout ? 'timeout' : 'unavailable',
        isTimeout ? 'OpenRouter timeout' : `OpenRouter network error: ${String(error)}`,
      );
    }
    const text = await res.text();
    if (!res.ok) throw errorFor(res.status, text, res.headers);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AiProviderError('unavailable', 'OpenRouter returned non-JSON body');
    }
  }

  return {
    name: 'openrouter',
    estimateCostUsd: (model, usage) => estimateAiCostUsd(model, usage),

    async completeJson(request): Promise<JsonCompletion> {
      const images = request.images ?? [];
      const model = images.length > 0 ? visionModel : parseModel;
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
      const timeout =
        request.timeoutMs ?? (images.length > 0 ? Math.max(timeoutMs, 45_000) : timeoutMs);
      const baseBody = {
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: userContent },
        ],
        usage: { include: true },
      };
      const formats: unknown[] = [
        {
          type: 'json_schema',
          json_schema: { name: request.schemaName, strict: true, schema: request.schema },
        },
        { type: 'json_object' },
        undefined,
      ];
      let lastError: AiProviderError | undefined;
      for (const responseFormat of formats) {
        try {
          const data = (await postJson(
            '/chat/completions',
            {
              ...baseBody,
              ...(responseFormat ? { response_format: responseFormat } : {}),
            },
            timeout,
          )) as ChatResponse;
          const raw = messageText(data.choices?.[0]?.message);
          return {
            content: extractJsonText(raw),
            model: data.model ?? model,
            usage: usageFromResponse(data.usage),
          };
        } catch (error) {
          if (error instanceof AiProviderError && isStructuredOutputRejected(error)) {
            lastError = error;
            continue;
          }
          throw error;
        }
      }
      throw (
        lastError ?? new AiProviderError('bad_request', 'OpenRouter rejected structured output')
      );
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
      const data = (await postJson(
        '/chat/completions',
        {
          model: advisorModel,
          temperature: 0.2,
          messages,
          usage: { include: true },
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
        },
        request.timeoutMs ?? Math.max(timeoutMs, 25_000),
      )) as ChatResponse;
      const message = data.choices?.[0]?.message;
      return {
        content: messageText(message) || null,
        toolCalls: (message?.tool_calls ?? []).map((c, i) => ({
          id: c.id ?? `call_${String(i)}`,
          name: c.function?.name ?? '',
          arguments: c.function?.arguments ?? '{}',
        })),
        model: data.model ?? advisorModel,
        usage: usageFromResponse(data.usage),
      };
    },

    async transcribe(request): Promise<Transcription> {
      const format = audioFormat(request.mimeType, request.fileName);
      const hints = [
        request.language ? `Мова: ${request.language}.` : null,
        'Поверни лише текст розпізнавання, без лапок, міток і коментарів.',
        request.prompt ? `Підказка словника: ${request.prompt}` : null,
      ]
        .filter(Boolean)
        .join(' ');
      const data = (await postJson(
        '/chat/completions',
        {
          model: voiceModel,
          temperature: 0,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: `Розпізнай усне повідомлення дослівно. ${hints}` },
                {
                  type: 'input_audio',
                  input_audio: { data: toBase64(request.audio), format },
                },
              ],
            },
          ],
          usage: { include: true },
        },
        request.timeoutMs ?? Math.max(timeoutMs, 20_000),
      )) as ChatResponse;
      const raw = messageText(data.choices?.[0]?.message).trim();
      const text = raw.replace(/^["«]|["»]$/g, '').trim();
      return {
        text,
        model: data.model ?? voiceModel,
        usage: usageFromResponse(data.usage),
      };
    },
  };
}

/** Сумісний аліас старої назви. */
export const createOpenAiProvider = createOpenRouterProvider;
export type OpenAiConfig = OpenRouterConfig;
