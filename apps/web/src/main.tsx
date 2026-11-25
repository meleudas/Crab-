import { createFinanceServices } from '@crab/core';
import { createSupabaseFinanceRepository, createSupabaseLiveUpdates } from '@crab/supabase';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { ToastProvider } from './components/Toast';
import { I18nProvider } from './i18n';
import { AdvisorProvider, createSupabaseAdvisorClient } from './lib/advisor';
import { SupabaseAuthProvider } from './lib/auth';
import { BankProvider, createSupabaseBankClient } from './lib/bank';
import { LiveUpdatesProvider } from './lib/live';
import { ServicesProvider } from './lib/services';
import { createAppQueryClient } from './lib/query-client';
import { UserScopedQueryCache } from './lib/user-query-cache';
import { createBrowserClient } from './lib/supabase';
import './styles.css';
import './ui.css';

const client = createBrowserClient();
const services = createFinanceServices(createSupabaseFinanceRepository(client));
const live = createSupabaseLiveUpdates(client);
const advisor = createSupabaseAdvisorClient(client);
const bank = createSupabaseBankClient(client);
const storage = typeof localStorage === 'undefined' ? null : localStorage;
const queryClient = createAppQueryClient({ persist: storage !== null });

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <SupabaseAuthProvider client={client}>
        <ServicesProvider services={services}>
          <AdvisorProvider client={advisor}>
            <BankProvider client={bank}>
              <QueryClientProvider client={queryClient}>
                <UserScopedQueryCache storage={storage}>
                  <LiveUpdatesProvider live={live}>
                    <BrowserRouter>
                      <ToastProvider>
                        <App />
                      </ToastProvider>
                    </BrowserRouter>
                  </LiveUpdatesProvider>
                </UserScopedQueryCache>
              </QueryClientProvider>
            </BankProvider>
          </AdvisorProvider>
        </ServicesProvider>
      </SupabaseAuthProvider>
    </I18nProvider>
  </StrictMode>,
);
