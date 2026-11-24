import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  correlationId,
  createLogger,
  createSentryReporter,
  parseSentryDsn,
  stackFrames,
} from './observability.js';

const DSN = 'https://publickey123@o4501.ingest.de.sentry.io/4508123';

function fakeFetch() {
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fn: typeof fetch = (url, init) => {
    sent.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return Promise.resolve(new Response('{}', { status: 200 }));
  };
  return { fn, sent };
}

describe('фаза 10: логи й Sentry', () => {
  it('DSN → envelope URL; невалідний DSN — null', () => {
    expect(parseSentryDsn(DSN)).toEqual({
      publicKey: 'publickey123',
      host: 'o4501.ingest.de.sentry.io',
      projectId: '4508123',
      envelopeUrl: 'https://o4501.ingest.de.sentry.io/api/4508123/envelope/',
    });
    expect(parseSentryDsn('https://k@self.host/sentry/7')?.envelopeUrl).toBe(
      'https://self.host/sentry/api/7/envelope/',
    );
    expect(parseSentryDsn('not a dsn')).toBeNull();
    expect(parseSentryDsn('https://host/1')).toBeNull();
  });

  it('без DSN — no-op: жодного мережевого запиту', async () => {
    const f = fakeFetch();
    const r = createSentryReporter({ dsn: null, fetch: f.fn });
    expect(r.enabled).toBe(false);
    const log = createLogger({ reporter: r, sink: () => undefined });
    log.error('boom', new Error('x'));
    await log.flush();
    expect(f.sent).toHaveLength(0);
  });

  it('помилка → JSON-рядок з correlation_id і подія Sentry без сум, назв і секретів', async () => {
    const f = fakeFetch();
    const lines: string[] = [];
    const log = createLogger({
      reporter: createSentryReporter({
        dsn: DSN,
        fetch: f.fn,
        environment: 'staging',
        release: 'crab@abc123',
        now: () => Date.parse('2026-11-24T20:00:00Z'),
      }),
      sink: (_level, line) => lines.push(line),
      now: () => Date.parse('2026-11-24T20:00:00Z'),
      fields: { component: 'telegram-bot' },
    }).child({ correlation_id: 'tg:9001' });
    log.error('advisor failed for «Максим»', new Error('budget «Таксі» 1 500 грн exceeded'), {
      update_id: 9001,
      question: 'скільки на Сільпо?',
      authorization: 'Bearer eyJabc.def.ghi',
    });
    await log.flush();

    const line = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(line).toMatchObject({
      level: 'error',
      time: '2026-11-24T20:00:00.000Z',
      msg: 'advisor failed for «‹назва›»',
      component: 'telegram-bot',
      correlation_id: 'tg:9001',
      update_id: 9001,
      question: '‹приховано›',
      authorization: '‹секрет›',
      error: { name: 'Error', message: 'budget «‹назва›» ‹сума› exceeded' },
    });

    expect(f.sent).toHaveLength(1);
    const req = f.sent[0];
    expect(req?.url).toBe('https://o4501.ingest.de.sentry.io/api/4508123/envelope/');
    expect(req?.headers['x-sentry-auth']).toBe(
      'Sentry sentry_version=7, sentry_client=crab/1.0, sentry_key=publickey123',
    );
    const [header, item, event] = (req?.body ?? '')
      .split('\n')
      .map((p) => JSON.parse(p) as Record<string, unknown>);
    expect(header?.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(item).toEqual({ type: 'event' });
    expect(event).toMatchObject({
      level: 'error',
      environment: 'staging',
      release: 'crab@abc123',
      message: { formatted: 'advisor failed for «‹назва›»' },
      exception: { values: [{ type: 'Error', value: 'budget «‹назва›» ‹сума› exceeded' }] },
      tags: { component: 'telegram-bot' },
      extra: { correlation_id: 'tg:9001', question: '‹приховано›', authorization: '‹секрет›' },
    });
    const raw = req?.body ?? '';
    for (const leaked of ['Максим', 'Таксі', '1 500', 'Сільпо', 'eyJabc'])
      expect(raw).not.toContain(leaked);
    const file = process.env.SENTRY_EVENT_FILE_P10;
    if (file) writeFileSync(file, `${JSON.stringify({ url: req?.url, event }, null, 2)}\n`);
  });

  it('info/warn не йдуть у Sentry; збій Sentry не ламає обробку', async () => {
    const failing: typeof fetch = () => Promise.reject(new Error('network'));
    const lines: string[] = [];
    const log = createLogger({
      reporter: createSentryReporter({ dsn: DSN, fetch: failing }),
      sink: (_l, line) => lines.push(line),
    });
    log.info('request', { route: 'notify', http_status: 200, duration_ms: 12 });
    log.warn('ai retry', { attempt: 1, error_kind: 'rate_limited' });
    log.error('x', new Error('y'));
    await expect(log.flush()).resolves.toBeUndefined();
    expect(lines.map((l) => (JSON.parse(l) as { level: string }).level)).toEqual([
      'info',
      'warning',
      'error',
    ]);
  });

  it('correlation_id із заголовка або новий; стек → кадри', () => {
    expect(correlationId(new Request('http://x', { headers: { 'x-request-id': 'req-42' } }))).toBe(
      'req-42',
    );
    expect(correlationId()).toMatch(/^[0-9a-f]{16}$/);
    const frames = stackFrames(
      'Error: x\n    at handle (file:///app/bundle.js:10:5)\n    at file:///app/index.ts:3:1',
    );
    expect(frames).toEqual([
      { filename: 'file:///app/index.ts', lineno: 3, colno: 1 },
      { function: 'handle', filename: 'file:///app/bundle.js', lineno: 10, colno: 5 },
    ]);
  });
});
