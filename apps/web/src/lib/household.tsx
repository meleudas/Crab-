import type { Household } from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServices } from './services';

export const householdsKey = ['households'] as const;

export function useHouseholds() {
  const services = useServices();
  return useQuery({ queryKey: householdsKey, queryFn: () => services.households.list() });
}

/** Поточний household (user_preferences.current_household_id, інакше перший активний). */
export function useCurrentHousehold(): { household: Household | null; isLoading: boolean } {
  const { data, isLoading } = useHouseholds();
  const active = (data ?? []).filter((h) => h.deletedAt === null);
  return { household: active.find((h) => h.isCurrent) ?? active[0] ?? null, isLoading };
}

export function useSwitchHousehold() {
  const services = useServices();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => services.households.switchTo(id),
    onSuccess: () => queryClient.invalidateQueries(),
  });
}

/** Household з гарантією наявності — для сторінок усередині Layout. */
export function useHousehold(): Household {
  const { household } = useCurrentHousehold();
  if (!household) throw new Error('No current household');
  return household;
}
