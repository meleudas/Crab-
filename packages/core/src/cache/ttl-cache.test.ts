import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtlCache } from './ttl-cache.js';

afterEach(() => vi.useRealTimers());

describe('TtlCache', () => {
  it('повертає значення до закінчення TTL і видаляє після', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'));
    const cache = new TtlCache();
    cache.set('k', 42, 1_000);
    expect(cache.get('k')).toBe(42);
    vi.advanceTimersByTime(999);
    expect(cache.get('k')).toBe(42);
    vi.advanceTimersByTime(2);
    expect(cache.get('k')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('дедуплікує паралельні промахи в один load', async () => {
    const cache = new TtlCache();
    let loads = 0;
    const load = () =>
      new Promise<number>((resolve) => {
        loads += 1;
        queueMicrotask(() => {
          resolve(7);
        });
      });
    const [a, b, c] = await Promise.all([
      cache.getOrSet('nbu', 5_000, load),
      cache.getOrSet('nbu', 5_000, load),
      cache.getOrSet('nbu', 5_000, load),
    ]);
    expect([a, b, c]).toEqual([7, 7, 7]);
    expect(loads).toBe(1);
    expect(await cache.getOrSet('nbu', 5_000, load)).toBe(7);
    expect(loads).toBe(1);
  });

  it('витісняє найстарші записи за max і чистить за префіксом', () => {
    const cache = new TtlCache({ max: 2 });
    cache.set('categories:h1', ['a'], 10_000);
    cache.set('rules:u1:h1', ['r'], 10_000);
    cache.set('categories:h2', ['b'], 10_000);
    expect(cache.get('categories:h1')).toBeUndefined();
    expect(cache.get('rules:u1:h1')).toEqual(['r']);
    expect(cache.get('categories:h2')).toEqual(['b']);
    cache.deletePrefix('categories:');
    expect(cache.get('categories:h2')).toBeUndefined();
    expect(cache.get('rules:u1:h1')).toEqual(['r']);
  });
});
