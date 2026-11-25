import { useState } from 'react';
import type { Household } from '@crab/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './auth';
import { useServices } from './services';

export const householdsKey = ['households'] as const;

/** Список бюджетів — ключ із user id: кеш одного акаунта ніколи не підставиться іншому. */
export function useHouseholds() {
  const services = useServices();
  const { user } = useAuth();
  return useQuery({
    queryKey: [...householdsKey, user?.id ?? 'anon'],
    queryFn: () => services.households.list(),
    enabled: Boolean(user),
  });
}

/**
 * Поточний household (user_preferences.current_household_id, інакше перший активний).
 * Вибір завжди лише з членств поточного користувача (my_households) — чужий id сюди не потрапить.
 */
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
  const [last, setLast] = useState<Household | null>(household);
  if (household && (last?.id !== household.id || last.deletedAt !== household.deletedAt)) {
    setLast(household);
  }
  const current = household ?? last;
  // Після soft-delete concurrent render ще коротко тримає сторінку;
  // повертаємо останній відомий household, поки RequireHousehold не зніме Layout.
  if (!current) throw new Error('No current household');
  return current;
}
