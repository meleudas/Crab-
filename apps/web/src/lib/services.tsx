import type { FinanceServices } from '@crab/core';
import { type ReactNode, createContext, useContext } from 'react';

const ServicesContext = createContext<FinanceServices | null>(null);

/** Прикладні сервіси ядра (ті самі, що використовуватиме бот). У тестах — поверх in-memory репозиторію. */
export function ServicesProvider({
  services,
  children,
}: {
  services: FinanceServices;
  children: ReactNode;
}) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

export function useServices(): FinanceServices {
  const value = useContext(ServicesContext);
  if (!value) throw new Error('useServices outside ServicesProvider');
  return value;
}
