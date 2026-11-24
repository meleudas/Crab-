import type { QueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { useServices } from './services';

export const keys = {
  accounts: (hid: string) => ['accounts', hid] as const,
  categories: (hid: string) => ['categories', hid] as const,
  transactions: (hid: string) => ['transactions', hid] as const,
  summary: (hid: string) => ['summary', hid] as const,
  members: (hid: string) => ['members', hid] as const,
};

export function useAccounts(hid: string) {
  const services = useServices();
  return useQuery({
    queryKey: keys.accounts(hid),
    queryFn: () => services.accounts.listWithBalances(hid),
  });
}

export function useCategories(hid: string) {
  const services = useServices();
  return useQuery({ queryKey: keys.categories(hid), queryFn: () => services.categories.list(hid) });
}

/** Після зміни транзакцій: список, зведення і баланси рахунків. */
export function invalidateMoney(queryClient: QueryClient, hid: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: keys.transactions(hid) }),
    queryClient.invalidateQueries({ queryKey: keys.summary(hid) }),
    queryClient.invalidateQueries({ queryKey: keys.accounts(hid) }),
  ]);
}
