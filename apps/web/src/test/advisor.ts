import { type AiProvider, askAdvisor, createFakeAiProvider, scriptedAdvisorReply } from '@crab/ai';
import type { FinanceServices } from '@crab/core';
import type { AdvisorClient } from '../lib/advisor';
import { NOW } from './render';

/** Клієнт порадника для тестів і скріншотів: той самий askAdvisor, що в Edge Function, локально. */
export function localAdvisorClient(
  services: FinanceServices,
  provider: AiProvider = createFakeAiProvider({ chatFallback: scriptedAdvisorReply }),
): AdvisorClient {
  return {
    async ask(householdId, question) {
      const household = (await services.households.list()).find((h) => h.id === householdId);
      if (!household) throw new Error('household not found');
      return askAdvisor(
        {
          provider,
          services,
          household,
          channel: 'web',
          recordCalls: () => Promise.resolve(),
          clock: () => NOW,
        },
        question,
      );
    },
  };
}
