import { describe, expect, it } from 'vitest';
import { createFakeAiProvider } from './fake.js';
import { createOpenRouterProvider, retryAfterMs } from './openrouter.js';
import { AiProviderError, type AiProvider, type ChatRequest } from './provider.js';
import { type RetryInfo, backoffDelay, withRetry } from './retry.js';

const req: ChatRequest = { purpose: 'advisor', messages: [{ role: 'user', content: 'x?' }] };

/** Провайдер, що спершу кидає задані помилки, а потім відповідає. */
function flaky(errors: AiProviderError[]) {
  const base = createFakeAiProvider({ chatFallback: 'ok' });
  const seen: (number | undefined)[] = [];
  const provider: AiProvider = {
    ...base,
    chat: (r) => {
      seen.push(r.timeoutMs);
      const e = errors.shift();
      return e ? Promise.reject(e) : base.chat(r);
    },
  };
  return { provider, seen };
}

function clockAndSleep() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: (ms: number) => {
      sleeps.push(ms);
      t += ms;
      return Promise.resolve();
    },
    advance: (ms: number) => (t += ms),
    sleeps,
  };
}

describe('фаза 10: повтори викликів AI', () => {
  it('експонента з повним jitter і стелею', () => {
    expect(backoffDelay(1, 500, 8000, () => 0.999)).toBe(499);
    expect(backoffDelay(3, 500, 8000, () => 0.5)).toBe(1000);
    expect(backoffDelay(10, 500, 8000, () => 1)).toBe(8000);
    expect(backoffDelay(2, 500, 8000, () => 0)).toBe(0);
  });

  it('503 → 429 → успіх; таймаут спроби не більший за залишок бюджету', async () => {
    const c = clockAndSleep();
    const { provider, seen } = flaky([
      new AiProviderError('unavailable', 'OpenRouter 503', 503),
      new AiProviderError('rate_limited', 'OpenRouter 429', 429, 2_000),
    ]);
    const retries: RetryInfo[] = [];
    const p = withRetry(provider, {
      now: c.now,
      sleep: c.sleep,
      random: () => 0.5,
      onRetry: (i) => retries.push(i),
    });
    expect((await p.chat(req)).content).toBe('ok');
    expect(c.sleeps).toEqual([250, 2_000]); // jitter 0,5·500; далі Retry-After переважає 0,5·1000
    expect(retries.map((r) => [r.attempt, r.error.kind])).toEqual([
      [1, 'unavailable'],
      [2, 'rate_limited'],
    ]);
    expect(seen).toEqual([20_000, 20_000, 20_000]);
  });

  it('auth / bad_request не повторюються; після maxAttempts — помилка далі (fallback у потоці)', async () => {
    const c = clockAndSleep();
    const auth = flaky([new AiProviderError('auth', 'OpenRouter 401', 401)]);
    await expect(withRetry(auth.provider, c).chat(req)).rejects.toMatchObject({ kind: 'auth' });
    expect(auth.seen).toHaveLength(1);
    const down = flaky([0, 1, 2].map(() => new AiProviderError('timeout', 'OpenRouter timeout')));
    await expect(withRetry(down.provider, c).chat(req)).rejects.toMatchObject({
      kind: 'timeout',
    });
    expect(down.seen).toHaveLength(3);
  });

  it('бюджет: повтор не стартує, якщо часу замало (Telegram чекає ~60 с)', async () => {
    const c = clockAndSleep();
    const base = flaky([]);
    let calls = 0;
    const slow: AiProvider = {
      ...base.provider,
      chat: (r) => {
        calls += 1;
        c.advance(r.timeoutMs ?? 0); // спроба «висить» до таймауту
        return Promise.reject(new AiProviderError('timeout', 'OpenRouter timeout'));
      },
    };
    await expect(withRetry(slow, { ...c, random: () => 0 }).chat(req)).rejects.toMatchObject({
      kind: 'timeout',
    });
    // бюджет chat 30 с: 20 с + повтор з таймаутом 10 с, далі часу немає
    expect(calls).toBe(2);
    expect(c.now()).toBe(30_000);
    // стеля від викликача (залишок ходу порадника)
    calls = 0;
    await expect(
      withRetry(slow, { ...c, random: () => 0 }).chat({ ...req, timeoutMs: 4_000 }),
    ).rejects.toMatchObject({ kind: 'timeout' });
    expect(calls).toBe(1);
  });

  it('OpenRouter: Retry-After із заголовків і таймаут запиту', async () => {
    expect(retryAfterMs(new Headers({ 'retry-after': '3' }))).toBe(3000);
    expect(retryAfterMs(new Headers({ 'retry-after-ms': '450' }))).toBe(450);
    expect(retryAfterMs(new Headers())).toBeUndefined();
    let n = 0;
    const fetchFn: typeof fetch = () => {
      n += 1;
      return Promise.resolve(
        n === 1
          ? new Response('{"error":{}}', { status: 429, headers: { 'retry-after-ms': '10' } })
          : new Response(
              JSON.stringify({ model: 'gpt-4.1', choices: [{ message: { content: 'добре' } }] }),
              { status: 200 },
            ),
      );
    };
    const c = clockAndSleep();
    const p = withRetry(createOpenRouterProvider({ apiKey: 'k', fetch: fetchFn }), c);
    expect((await p.chat(req)).content).toBe('добре');
    expect(n).toBe(2);
    expect(c.sleeps[0]).toBeGreaterThanOrEqual(10);
  });
});
