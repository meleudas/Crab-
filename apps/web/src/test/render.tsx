import {
  type FinanceServices,
  type LiveUpdates,
  createFinanceServices,
  createMemoryLiveUpdates,
  createMemoryRepository,
} from '@crab/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createTestQueryClient } from '../lib/query-client';
import { MemoryRouter } from 'react-router';
import { App } from '../App';
import { ToastProvider } from '../components/Toast';
import { I18nProvider } from '../i18n';
import { type AdvisorClient, AdvisorProvider } from '../lib/advisor';
import { StaticAuthProvider } from '../lib/auth';
import { type BankClient, BankProvider } from '../lib/bank';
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
  bank: BankClient | null = null,
) {
  const queryClient = createTestQueryClient();
  const withBank = (node: ReactNode) =>
    bank ? <BankProvider client={bank}>{node}</BankProvider> : node;
  return render(
    <I18nProvider>
      <StaticAuthProvider
        value={{
          user: { id: 'user-1', email: 'max@example.test' },
          sendMagicLink: () => Promise.resolve(),
          signInWithPassword: () => Promise.resolve(),
          signOut: () => Promise.resolve(),
        }}
      >
        <ServicesProvider services={services}>
          <AdvisorProvider client={advisor ?? unavailableAdvisor}>
            {withBank(
              <QueryClientProvider client={queryClient}>
                <LiveUpdatesProvider live={live}>
                  <MemoryRouter initialEntries={[path]}>
                    <ToastProvider>
                      <App />
                    </ToastProvider>
                  </MemoryRouter>
                </LiveUpdatesProvider>
              </QueryClientProvider>,
            )}
          </AdvisorProvider>
        </ServicesProvider>
      </StaticAuthProvider>
    </I18nProvider>,
  );
}

/**
 * Вибір у кастомному Select/MultiSelect: відкрити, клікнути опцію за значенням (data-value)
 * або назвою. Для MultiSelect список лишається відкритим — `close: true` закриває Esc.
 */
export async function choose(
  user: { click: (el: Element) => Promise<void>; keyboard: (text: string) => Promise<void> },
  trigger: HTMLElement,
  option: string | RegExp,
  { close = false }: { close?: boolean } = {},
): Promise<void> {
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  const byValue =
    typeof option === 'string'
      ? listbox.querySelector<HTMLElement>(`[data-value="${CSS.escape(option)}"]`)
      : null;
  await user.click(byValue ?? within(listbox).getByRole('option', { name: option }));
  if (close) await user.keyboard('{Escape}');
}
