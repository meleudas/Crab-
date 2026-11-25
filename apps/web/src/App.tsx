import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { Layout } from './components/Layout';
import { useI18n } from './i18n';
import { useAuth } from './lib/auth';
import { useCurrentHousehold } from './lib/household';
import { AccountsPage } from './pages/AccountsPage';
import { AdvisorPage } from './pages/AdvisorPage';
import { BudgetsPage } from './pages/BudgetsPage';
import { ConfirmDeletePage } from './pages/ConfirmDeletePage';
import { CategoriesPage } from './pages/CategoriesPage';
import { GoalsPage } from './pages/GoalsPage';
import { LoginPage } from './pages/LoginPage';
import { InvitePage, OnboardingPage } from './pages/OnboardingPage';
import { ReceiptsPage } from './pages/ReceiptsPage';
import { RecurringPage } from './pages/RecurringPage';
import { SettingsPage } from './pages/SettingsPage';
import { TransactionsPage } from './pages/TransactionsPage';
import { TransfersPage } from './pages/TransfersPage';

// Recharts — окремим чанком: решта застосунку не чекає на бібліотеку графіків.
const AnalyticsPage = lazy(() =>
  import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })),
);

function Loading() {
  const { t } = useI18n();
  return <p className="centered muted">{t('common.loading')}</p>;
}

function InviteRoute() {
  const { token = '' } = useParams();
  return <InvitePage token={token} />;
}

/** Без household — онбординг (створити / прийняти інвайт), інакше — застосунок. */
function RequireHousehold() {
  const { household, isLoading } = useCurrentHousehold();
  if (isLoading) return <Loading />;
  if (!household) {
    // Немає активних (новий користувач або всі soft-deleted) — онбординг, там же відновлення.
    return <OnboardingPage />;
  }
  return <Layout />;
}

export function App() {
  const { user } = useAuth();
  if (user === undefined) return <Loading />;
  if (user === null) return <LoginPage />;
  return (
    <Routes>
      <Route path="/invite/:token" element={<InviteRoute />} />
      <Route path="/confirm-delete" element={<ConfirmDeletePage />} />
      <Route path="/households/new" element={<OnboardingPage />} />
      <Route element={<RequireHousehold />}>
        <Route
          path="/analytics"
          element={
            <Suspense fallback={<Loading />}>
              <AnalyticsPage />
            </Suspense>
          }
        />
        <Route path="/advisor" element={<AdvisorPage />} />
        <Route path="/transactions" element={<TransactionsPage />} />
        <Route path="/transfers" element={<TransfersPage />} />
        <Route path="/accounts" element={<AccountsPage />} />
        <Route path="/budgets" element={<BudgetsPage />} />
        <Route path="/goals" element={<GoalsPage />} />
        <Route path="/payments" element={<RecurringPage />} />
        <Route path="/receipts" element={<ReceiptsPage />} />
        <Route path="/categories" element={<CategoriesPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/transactions" replace />} />
      </Route>
    </Routes>
  );
}
