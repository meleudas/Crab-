import { describe, expect, it } from 'vitest';
import { createFinanceServices } from './index.js';
import { createMemoryRepository } from './memory-repository.js';
import { RATE_LIMITS, rateWindow, retryAfterText } from './rate-limits.js';

describe('фаза 10: ліміти частоти на household', () => {
  it('фіксоване вікно: понад ліміт — відмова, нове вікно — знову можна', async () => {
    let now = '2026-11-24T08:00:10Z';
    const clock = () => now;
    const repo = createMemoryRepository({ clock });
    const svc = createFinanceServices(repo, clock);
    const hid = await svc.households.create({ name: 'Сімʼя', displayName: 'Макс' });
    const { limit } = RATE_LIMITS.bot;
    for (let i = 1; i <= limit; i++) {
      expect((await svc.households.consumeRate(hid, 'bot')).allowed).toBe(true);
    }
    const over = await svc.households.consumeRate(hid, 'bot');
    expect(over).toEqual({ allowed: false, hits: limit + 1, limit, retryAfterSec: 290 });
    // інший кошик — окремий лічильник
    expect((await svc.households.consumeRate(hid, 'ai')).allowed).toBe(true);
    now = '2026-11-24T08:05:00Z';
    expect(await svc.households.consumeRate(hid, 'bot')).toMatchObject({ allowed: true, hits: 1 });
  });

  it('вікно і текст «спробуйте за …»', () => {
    expect(rateWindow(Date.parse('2026-11-24T08:59:30Z'), 3600)).toEqual({
      startMs: Date.parse('2026-11-24T08:00:00Z'),
      retryAfterSec: 30,
    });
    expect(retryAfterText(30)).toBe('30 с');
    expect(retryAfterText(290)).toBe('5 хв');
    expect(retryAfterText(3600)).toBe('1 год');
  });
});
