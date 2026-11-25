import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { Layout } from './components/Layout';
import { useI18n } from './i18n';
import { useAuth } from './lib/auth';
import { useCurrentHousehold } from './lib/household';
import { LoginPage } from './pages/LoginPage';

const AccountsPage = lazy(async () => {
  const m = await import('./pages/AccountsPage');
  return { default: m.AccountsPage };
});
const AdvisorPage = lazy(async () => {
  const m = await import('./pages/AdvisorPage');
  return { default: m.AdvisorPage };
});
const AnalyticsPage = lazy(async () => {
  const m = await import('./pages/AnalyticsPage');
  return { default: m.AnalyticsPage };
});
const BudgetsPage = lazy(async () => {
  const m = await import('./pages/BudgetsPage');
  return { default: m.BudgetsPage };
});
const ConfirmDeletePage = lazy(async () => {
  const m = await import('./pages/ConfirmDeletePage');
  return { default: m.ConfirmDeletePage };
});
const CategoriesPage = lazy(async () => {
  const m = await import('./pages/CategoriesPage');
  return { default: m.CategoriesPage };
});
const GoalsPage = lazy(async () => {
  const m = await import('./pages/GoalsPage');
  return { default: m.GoalsPage };
});
const OnboardingPage = lazy(async () => {
  const m = await import('./pages/OnboardingPage');
  return { default: m.OnboardingPage };
});
const InvitePage = lazy(async () => {
  const m = await import('./pages/OnboardingPage');
  return { default: m.InvitePage };
});
const ReceiptsPage = lazy(async () => {
  const m = await import('./pages/ReceiptsPage');
  return { default: m.ReceiptsPage };
});
const RecurringPage = lazy(async () => {
  const m = await import('./pages/RecurringPage');
  return { default: m.RecurringPage };
});
const SettingsPage = lazy(async () => {
  const m = await import('./pages/SettingsPage');
  return { default: m.SettingsPage };
});
const TransactionsPage = lazy(async () => {
  const m = await import('./pages/TransactionsPage');
  return { default: m.TransactionsPage };
});
const TransfersPage = lazy(async () => {
  const m = await import('./pages/TransfersPage');
  return { default: m.TransfersPage };
});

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
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/invite/:token" element={<InviteRoute />} />
        <Route path="/confirm-delete" element={<ConfirmDeletePage />} />
        <Route path="/households/new" element={<OnboardingPage />} />
        <Route element={<RequireHousehold />}>
          <Route path="/analytics" element={<AnalyticsPage />} />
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
    </Suspense>
  );
}
