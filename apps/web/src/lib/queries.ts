import type { QueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { useServices } from './services';

export const keys = {
  accounts: (hid: string) => ['accounts', hid] as const,
  netWorth: (hid: string) => ['netWorth', hid] as const,
  categories: (hid: string) => ['categories', hid] as const,
  transactions: (hid: string) => ['transactions', hid] as const,
  transfers: (hid: string) => ['transfers', hid] as const,
  summary: (hid: string) => ['summary', hid] as const,
  budgets: (hid: string) => ['budgets', hid] as const,
  members: (hid: string) => ['members', hid] as const,
  receipts: (hid: string) => ['receipts', hid] as const,
  aiUsage: (hid: string) => ['aiUsage', hid] as const,
  goals: (hid: string) => ['goals', hid] as const,
  recurring: (hid: string) => ['recurring', hid] as const,
  analytics: (hid: string) => ['analytics', hid] as const,
  telegram: ['telegram'] as const,
  memberSettings: (hid: string) => ['memberSettings', hid] as const,
  categoryRules: (hid: string) => ['categoryRules', hid] as const,
  advisor: (hid: string) => ['advisor', hid] as const,
};

export function useAccounts(hid: string) {
  const services = useServices();
  return useQuery({
    queryKey: keys.accounts(hid),
    queryFn: () => services.accounts.listWithBalances(hid),
  });
}

export function useNetWorth(hid: string) {
  const services = useServices();
  return useQuery({ queryKey: keys.netWorth(hid), queryFn: () => services.accounts.netWorth(hid) });
}

export function useCategories(hid: string) {
  const services = useServices();
  return useQuery({ queryKey: keys.categories(hid), queryFn: () => services.categories.list(hid) });
}

/** Після зміни транзакцій чи переказів: списки, зведення, баланси і бюджети. */
export function invalidateMoney(queryClient: QueryClient, hid: string): Promise<unknown> {
  return Promise.all(
    [
      keys.transactions(hid),
      keys.transfers(hid),
      keys.summary(hid),
      keys.accounts(hid),
      keys.netWorth(hid),
      keys.budgets(hid),
      keys.receipts(hid),
      keys.goals(hid),
      keys.recurring(hid),
      keys.analytics(hid),
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  );
}
