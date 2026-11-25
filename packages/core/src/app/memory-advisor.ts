import type {
  AdvisorAction,
  AdvisorActionStatus,
  AdvisorMessage,
  NewAdvisorAction,
  NewAdvisorMessage,
} from './advisor.js';
import type { FinanceRepository } from './ports.js';

type AdvisorMethods = Pick<
  FinanceRepository,
  | 'listAdvisorMessages'
  | 'addAdvisorMessage'
  | 'clearAdvisorMessages'
  | 'createAdvisorAction'
  | 'getAdvisorAction'
  | 'listAdvisorActions'
  | 'transitionAdvisorAction'
>;

/** In-memory історія порадника й дії (один користувач — як і решта memory-репозиторію). */
export function createMemoryAdvisor(deps: {
  id: (prefix: string) => string;
  nowIso: () => string;
}): AdvisorMethods & { messages: AdvisorMessage[]; actions: AdvisorAction[] } {
  const messages: AdvisorMessage[] = [];
  const actions: AdvisorAction[] = [];
  return {
    messages,
    actions,
    listAdvisorMessages(householdId, limit) {
      const own = messages.filter((m) => m.householdId === householdId);
      return Promise.resolve(own.slice(Math.max(0, own.length - limit)));
    },
    addAdvisorMessage(input: NewAdvisorMessage) {
      const m: AdvisorMessage = { ...input, id: deps.id('am'), createdAt: deps.nowIso() };
      messages.push(m);
      return Promise.resolve(m);
    },
    clearAdvisorMessages(householdId) {
      for (let i = messages.length - 1; i >= 0; i--)
        if (messages[i]?.householdId === householdId) messages.splice(i, 1);
      return Promise.resolve();
    },
    createAdvisorAction(input: NewAdvisorAction) {
      const a: AdvisorAction = {
        id: deps.id('aa'),
        householdId: input.householdId,
        kind: input.payload.kind,
        payload: input.payload,
        summary: input.summary,
        status: 'pending',
        resultId: null,
        createdAt: deps.nowIso(),
      };
      actions.push(a);
      return Promise.resolve(a);
    },
    getAdvisorAction(householdId, actionId) {
      return Promise.resolve(
        actions.find((a) => a.id === actionId && a.householdId === householdId) ?? null,
      );
    },
    listAdvisorActions(householdId, status?: AdvisorActionStatus) {
      return Promise.resolve(
        actions.filter(
          (a) => a.householdId === householdId && (status === undefined || a.status === status),
        ),
      );
    },
    transitionAdvisorAction(householdId, actionId, from, to, resultId) {
      const i = actions.findIndex((a) => a.id === actionId && a.householdId === householdId);
      const a = actions[i];
      if (a?.status !== from) return Promise.resolve(null);
      const next: AdvisorAction = { ...a, status: to, resultId };
      actions[i] = next;
      return Promise.resolve(next);
    },
  };
}
