import { createMemoryLiveUpdates } from '@crab/core';
import type { CrabSupabaseClient } from '@crab/supabase';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  type AdvisorClient,
  AdvisorRateLimitedError,
  AdvisorUnavailableError,
  createSupabaseAdvisorClient,
} from './lib/advisor';
import { memoryServices, renderApp, seedHousehold } from './test/render';

function invokeReturning(res: Response): CrabSupabaseClient {
  return {
    functions: {
      invoke: () =>
        Promise.resolve({ data: null, error: { name: 'FunctionsHttpError', context: res } }),
    },
  } as unknown as CrabSupabaseClient;
}

describe('web: фаза 10', () => {
  it('429 від Edge Function → AdvisorRateLimitedError з Retry-After; 5xx → недоступний', async () => {
    const limited = createSupabaseAdvisorClient(
      invokeReturning(
        new Response('{"error":"rate_limited"}', {
          status: 429,
          headers: { 'retry-after': '1200' },
        }),
      ),
    );
    const err: unknown = await limited.ask('h', 'q').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdvisorRateLimitedError);
    expect((err as AdvisorRateLimitedError).retryAfterSec).toBe(1200);
    const down = createSupabaseAdvisorClient(invokeReturning(new Response('', { status: 503 })));
    await expect(down.ask('h', 'q')).rejects.toBeInstanceOf(AdvisorUnavailableError);
  });

  it('порадник: ліміт частоти household — зрозуміле повідомлення; у налаштуваннях — про алерти витрат', async () => {
    const { services } = memoryServices();
    await seedHousehold(services);
    const user = userEvent.setup();
    const limited: AdvisorClient = { ask: () => Promise.reject(new AdvisorRateLimitedError(1200)) };
    const { unmount } = renderApp(services, '/advisor', createMemoryLiveUpdates(), limited);
    await user.type(await screen.findByLabelText('Ваше питання'), 'Скільки на кафе?');
    await user.click(screen.getByRole('button', { name: 'Запитати' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Забагато AI-запитів від вашого household за годину. Спробуйте знову приблизно за 20 хв.',
    );
    unmount();

    renderApp(services, '/settings');
    expect(
      await screen.findByText(
        'Власник отримує в Telegram попередження, коли витрати на AI за день сягають 50%, 80% і 100% ліміту.',
      ),
    ).toBeTruthy();
  });
});
