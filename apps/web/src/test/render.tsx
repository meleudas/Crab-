import {
  type FinanceServices,
  type LiveUpdates,
  createFinanceServices,
  createMemoryLiveUpdates,
  createMemoryRepository,
} from '@crab/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { App } from '../App';
import { ToastProvider } from '../components/Toast';
import { I18nProvider } from '../i18n';
import { type AdvisorClient, AdvisorProvider } from '../lib/advisor';
import { StaticAuthProvider } from '../lib/auth';
import { LiveUpdatesProvider } from '../lib/live';
import { ServicesProvider } from '../lib/services';

export const NOW = '2026-11-24T08:00:00Z';

export function memoryServices(fxRates?: Record<string, string>) {
  const clock = () => NOW;
  const repo = createMemoryRepository(fxRates ? { fxRates, clock } : { clock });
  return { repo, services: createFinanceServices(repo, () => NOW) };
}

/** Household з рахунком і парою категорій — типовий стан після онбордингу. */
export async function seedHousehold(services: FinanceServices, name = 'Дім') {
  const hid = await services.households.create({ name, displayName: 'Макс' });
  const card = await services.accounts.create({
    householdId: hid,
    name: 'Картка',
    type: 'card',
    currency: 'UAH',
    openingBalance: '1000',
  });
  const food = await services.categories.create({ householdId: hid, name: 'Їжа', icon: '🍽' });
  const groceries = await services.categories.create({
    householdId: hid,
    name: 'Продукти',
    parentId: food.id,
  });
  await services.categories.create({ householdId: hid, name: 'Зарплата', kind: 'income' });
  return { hid, card, food, groceries };
}

const unavailableAdvisor: AdvisorClient = {
  ask: () => Promise.reject(new Error('advisor not configured in this test')),
};

export function renderApp(
  services: FinanceServices,
  path = '/transactions',
  live: LiveUpdates = createMemoryLiveUpdates(),
  advisor: AdvisorClient | null = null,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nProvider>
      <StaticAuthProvider
        value={{
          user: { id: 'user-1', email: 'max@example.test' },
          sendMagicLink: () => Promise.resolve(),
          signOut: () => Promise.resolve(),
        }}
      >
        <ServicesProvider services={services}>
          <AdvisorProvider client={advisor ?? unavailableAdvisor}>
            <QueryClientProvider client={queryClient}>
              <LiveUpdatesProvider live={live}>
                <MemoryRouter initialEntries={[path]}>
                  <ToastProvider>
                    <App />
                  </ToastProvider>
                </MemoryRouter>
              </LiveUpdatesProvider>
            </QueryClientProvider>
          </AdvisorProvider>
        </ServicesProvider>
      </StaticAuthProvider>
    </I18nProvider>,
  );
}
