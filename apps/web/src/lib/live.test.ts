import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLiveInvalidator } from './live';
import { keys } from './queries';

afterEach(() => vi.useRealTimers());

describe('createLiveInvalidator', () => {
  it('пачкує події і інвалідовує залежні ключі один раз', () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const invalidated: string[] = [];
    const orig = client.invalidateQueries.bind(client);
    vi.spyOn(client, 'invalidateQueries').mockImplementation((opts, rest) => {
      if (opts && typeof opts === 'object' && 'queryKey' in opts)
        invalidated.push(JSON.stringify(opts.queryKey));
      return orig(opts, rest);
    });

    const hid = 'h1';
    const inv = createLiveInvalidator(client, hid, 250);
    inv.push('transactions');
    inv.push('transfers');
    inv.push('transactions');
    expect(invalidated).toEqual([]);
    vi.advanceTimersByTime(250);
    expect(invalidated).toContain(JSON.stringify(keys.transactions(hid)));
    expect(invalidated).toContain(JSON.stringify(keys.accounts(hid)));
    expect(invalidated.filter((k) => k === JSON.stringify(keys.transactions(hid)))).toHaveLength(1);
    inv.dispose();
  });
});
