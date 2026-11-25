import { NavLink, Outlet, useNavigate } from 'react-router';
import { useI18n } from '../i18n';
import { useAuth } from '../lib/auth';
import { useCurrentHousehold, useHouseholds, useSwitchHousehold } from '../lib/household';
import { useLiveUpdates } from '../lib/live';

export function HouseholdSwitcher() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { data } = useHouseholds();
  const { household } = useCurrentHousehold();
  const switchTo = useSwitchHousehold();
  const active = (data ?? []).filter((h) => h.deletedAt === null);
  return (
    <label className="switcher">
      <span className="sr-only">{t('switcher.label')}</span>
      <select
        value={household?.id ?? ''}
        onChange={(e) => {
          if (e.target.value === '__new') {
            void navigate('/households/new');
          } else {
            switchTo.mutate(e.target.value);
          }
        }}
      >
        {active.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
        <option value="__new">{t('switcher.new')}</option>
      </select>
    </label>
  );
}

export function Layout() {
  const { t, locale, setLocale } = useI18n();
  const auth = useAuth();
  const { household } = useCurrentHousehold();
  const live = useLiveUpdates(household?.id);
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            🦀
          </span>
          {t('app.name')}
        </div>
        <HouseholdSwitcher />
        <nav className="tabs">
          <NavLink to="/analytics">{t('nav.analytics')}</NavLink>
          <NavLink to="/advisor">{t('nav.advisor')}</NavLink>
          <NavLink to="/transactions">{t('nav.transactions')}</NavLink>
          <NavLink to="/transfers">{t('nav.transfers')}</NavLink>
          <NavLink to="/accounts">{t('nav.accounts')}</NavLink>
          <NavLink to="/budgets">{t('nav.budgets')}</NavLink>
          <NavLink to="/goals">{t('nav.goals')}</NavLink>
          <NavLink to="/payments">{t('nav.payments')}</NavLink>
          <NavLink to="/receipts">{t('nav.receipts')}</NavLink>
          <NavLink to="/categories">{t('nav.categories')}</NavLink>
          <NavLink to="/settings">{t('nav.settings')}</NavLink>
        </nav>
        <div className="topbar-right">
          {live ? (
            <span
              className={`live-dot ${live}`}
              title={t(`live.${live}Hint`)}
              data-testid="live-status"
            >
              {t(`live.${live}`)}
            </span>
          ) : null}
          <button
            type="button"
            className="link"
            onClick={() => {
              setLocale(locale === 'uk' ? 'en' : 'uk');
            }}
          >
            {locale === 'uk' ? 'EN' : 'УКР'}
          </button>
          <span className="muted small">{auth.user?.email}</span>
          <button type="button" className="link" onClick={() => void auth.signOut()}>
            {t('auth.signOut')}
          </button>
        </div>
      </header>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
