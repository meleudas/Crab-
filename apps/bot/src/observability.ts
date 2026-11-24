// Фаза 10 (рішення 66, 69): структуровані логи (JSON з correlation_id) і помилки в Sentry.
// Без SDK — envelope через fetch, тож однаково працює в Node і в Deno (Edge Functions). Без DSN
// Sentry вимкнено (no-op), логи йдуть лише в stdout (їх збирає Supabase / хостинг). Усе, що
// виходить назовні, проходить маскування: суми, назви, токени (scrubText / scrubValue з @crab/core).
import { scrubText, scrubValue } from '@crab/core';
import type { Env } from './ai-env.js';

export type LogLevel = 'debug' | 'info' | 'warning' | 'error';
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  /** Сумісно з `{ error(message, error) }` фаз 4–9; третій аргумент — службові поля. */
  error(message: string, error?: unknown, fields?: LogFields): void;
  child(fields: LogFields): Logger;
  /** Дочекатися відправки подій у Sentry (не довше `timeoutMs`) — перед відповіддю Edge Function. */
  flush(timeoutMs?: number): Promise<void>;
}

export interface SentryDsn {
  readonly publicKey: string;
  readonly host: string;
  readonly projectId: string;
  /** https://host[/prefix]/api/<project>/envelope/ */
  readonly envelopeUrl: string;
}

/** `https://<key>@<host>[/<prefix>]/<project>` → складники; невалідний DSN — null. */
export function parseSentryDsn(dsn: string): SentryDsn | null {
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return null;
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const projectId = parts.pop();
  if (!url.username || !projectId || !/^\d+$/.test(projectId)) return null;
  const prefix = parts.length > 0 ? `/${parts.join('/')}` : '';
  return {
    publicKey: url.username,
    host: url.host,
    projectId,
    envelopeUrl: `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/`,
  };
}

export interface SentryEvent {
  readonly event_id: string;
  readonly timestamp: number;
  readonly platform: 'javascript';
  readonly level: LogLevel;
  readonly logger: 'crab';
  readonly environment: string;
  readonly release?: string;
  readonly server_name?: string;
  readonly message?: { formatted: string };
  readonly exception?: {
    values: { type: string; value: string; stacktrace?: { frames: StackFrame[] } }[];
  };
  readonly tags: Record<string, string>;
  readonly extra: Record<string, unknown>;
}

interface StackFrame {
  function?: string;
  filename?: string;
  lineno?: number;
  colno?: number;
}

/** Стек V8 → кадри Sentry (знизу вгору). Лише імена функцій і файлів — без значень змінних. */
export function stackFrames(stack: string | undefined): StackFrame[] {
  if (!stack) return [];
  const frames: StackFrame[] = [];
  for (const line of stack.split('\n').slice(1, 40)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const [, fn, filename, lineno, colno] = m;
    frames.push({
      ...(fn ? { function: fn } : {}),
      ...(filename ? { filename } : {}),
      lineno: Number(lineno),
      colno: Number(colno),
    });
  }
  return frames.reverse();
}

const randomHex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

export interface ReporterOptions {
  readonly dsn?: string | null;
  readonly environment?: string;
  readonly release?: string;
  readonly serverName?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  capture(input: {
    level: LogLevel;
    message: string;
    error?: unknown;
    fields?: LogFields;
  }): Promise<void>;
}

/** Подія Sentry з уже замаскованими повідомленням, винятком і полями. */
/** Не-Error значення (рядок, обʼєкт) — у читабельний текст; undefined/функції → 'unknown'. */
function describeThrown(err: unknown): string {
  if (typeof err === 'string') return err;
  if (typeof err === 'bigint' || typeof err === 'number' || typeof err === 'boolean')
    return String(err);
  if (err === undefined || typeof err === 'function' || typeof err === 'symbol') return 'unknown';
  return JSON.stringify(err);
}

export function buildSentryEvent(
  input: { level: LogLevel; message: string; error?: unknown; fields?: LogFields },
  options: { environment: string; release?: string; serverName?: string; now: number },
): SentryEvent {
  const err = input.error;
  const fields = (scrubValue(input.fields ?? {}) ?? {}) as Record<string, unknown>;
  const tags: Record<string, string> = {};
  for (const key of ['component', 'kind', 'route', 'purpose', 'error_kind'] as const) {
    const v = fields[key];
    if (typeof v === 'string') tags[key] = v;
  }
  return {
    event_id: randomHex(16),
    timestamp: options.now / 1000,
    platform: 'javascript',
    level: input.level,
    logger: 'crab',
    environment: options.environment,
    ...(options.release ? { release: options.release } : {}),
    ...(options.serverName ? { server_name: options.serverName } : {}),
    message: { formatted: scrubText(input.message) },
    ...(err !== undefined
      ? {
          exception: {
            values: [
              err instanceof Error
                ? {
                    type: err.name,
                    value: scrubText(err.message),
                    stacktrace: { frames: stackFrames(err.stack) },
                  }
                : {
                    type: 'Error',
                    value: scrubText(describeThrown(err)),
                  },
            ],
          },
        }
      : {}),
    tags,
    extra: fields,
  };
}

/** Sentry через envelope API. DSN не задано або невалідний — no-op (тести, локально). */
export function createSentryReporter(options: ReporterOptions = {}): ErrorReporter {
  const dsn = options.dsn ? parseSentryDsn(options.dsn) : null;
  if (!dsn) return { enabled: false, capture: () => Promise.resolve() };
  const doFetch = options.fetch ?? fetch;
  const environment = options.environment ?? 'production';
  const clock = options.now ?? Date.now;
  return {
    enabled: true,
    async capture(input) {
      const event = buildSentryEvent(input, {
        environment,
        now: clock(),
        ...(options.release ? { release: options.release } : {}),
        ...(options.serverName ? { serverName: options.serverName } : {}),
      });
      const body = [
        JSON.stringify({ event_id: event.event_id, sent_at: new Date(clock()).toISOString() }),
        JSON.stringify({ type: 'event' }),
        JSON.stringify(event),
      ].join('\n');
      try {
        await doFetch(dsn.envelopeUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-sentry-envelope',
            'x-sentry-auth': `Sentry sentry_version=7, sentry_client=crab/1.0, sentry_key=${dsn.publicKey}`,
          },
          body,
          signal: AbortSignal.timeout(3_000),
        });
      } catch {
        // Sentry недоступний — не ламаємо обробку; рядок уже є в stdout
      }
    },
  };
}

export interface LoggerOptions {
  readonly reporter?: ErrorReporter;
  /** Куди писати JSON-рядки (за замовчуванням console). */
  readonly sink?: (level: LogLevel, line: string) => void;
  readonly fields?: LogFields;
  readonly now?: () => number;
  /** Мінімальний рівень, що йде в Sentry (за замовчуванням error). */
  readonly reportLevel?: 'warning' | 'error';
}

const consoleSink = (level: LogLevel, line: string) => {
  if (level === 'error') console.error(line);
  else if (level === 'warning') console.warn(line);
  else console.log(line);
};

export function createLogger(options: LoggerOptions = {}): Logger {
  const reporter = options.reporter ?? createSentryReporter();
  const sink = options.sink ?? consoleSink;
  const clock = options.now ?? Date.now;
  const pending = new Set<Promise<void>>();
  const reportWarnings = options.reportLevel === 'warning';

  function make(base: LogFields): Logger {
    const write = (level: LogLevel, message: string, error: unknown, fields?: LogFields) => {
      const all = { ...base, ...fields };
      const line = {
        level,
        time: new Date(clock()).toISOString(),
        msg: scrubText(message),
        ...(scrubValue(all) as Record<string, unknown>),
        ...(error !== undefined ? { error: scrubValue(error, 'error_detail') } : {}),
      };
      sink(level, JSON.stringify(line));
      if (reporter.enabled && (level === 'error' || (reportWarnings && level === 'warning'))) {
        const p = reporter.capture({
          level,
          message,
          ...(error !== undefined ? { error } : {}),
          fields: all,
        });
        pending.add(p);
        void p.finally(() => pending.delete(p));
      }
    };
    return {
      info: (message, fields) => {
        write('info', message, undefined, fields);
      },
      warn: (message, fields) => {
        write('warning', message, undefined, fields);
      },
      error: (message, error, fields) => {
        write('error', message, error, fields);
      },
      child: (fields) => make({ ...base, ...fields }),
      async flush(timeoutMs = 2_000) {
        if (pending.size === 0) return;
        await Promise.race([
          Promise.allSettled([...pending]),
          new Promise((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
      },
    };
  }
  return make(options.fields ?? {});
}

/** Логер з env: SENTRY_DSN (необовʼязково), SENTRY_ENVIRONMENT, CRAB_RELEASE. */
export function loggerFromEnv(env: Env, component: string): Logger {
  const release = env('CRAB_RELEASE');
  return createLogger({
    reporter: createSentryReporter({
      dsn: env('SENTRY_DSN') ?? null,
      environment: env('SENTRY_ENVIRONMENT') ?? 'production',
      serverName: component,
      ...(release ? { release } : {}),
    }),
    fields: { component },
  });
}

/** Новий correlation_id (або взятий із заголовка x-request-id / x-correlation-id). */
export function correlationId(req?: Request): string {
  const header = req?.headers.get('x-correlation-id') ?? req?.headers.get('x-request-id');
  if (header && /^[\w.:-]{1,80}$/.test(header)) return header;
  return randomHex(8);
}
