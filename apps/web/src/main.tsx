import { createFinanceServices } from '@crab/core';
import { createSupabaseFinanceRepository } from '@crab/supabase';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { ToastProvider } from './components/Toast';
import { I18nProvider } from './i18n';
import { SupabaseAuthProvider } from './lib/auth';
import { ServicesProvider } from './lib/services';
import { createBrowserClient } from './lib/supabase';
import './styles.css';

const client = createBrowserClient();
const services = createFinanceServices(createSupabaseFinanceRepository(client));
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
});

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <SupabaseAuthProvider client={client}>
        <ServicesProvider services={services}>
          <QueryClientProvider client={queryClient}>
            <BrowserRouter>
              <ToastProvider>
                <App />
              </ToastProvider>
            </BrowserRouter>
          </QueryClientProvider>
        </ServicesProvider>
      </SupabaseAuthProvider>
    </I18nProvider>
  </StrictMode>,
);
