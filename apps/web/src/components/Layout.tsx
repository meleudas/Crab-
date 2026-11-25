import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  Command as CommandIcon,
  Keyboard,
  Languages,
  ListChecks,
  LogOut,
  Menu,
  MoreHorizontal,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useI18n } from '../i18n';
import { useAuth } from '../lib/auth';
import { EVENTS, emit, on } from '../lib/commands';
import { useCurrentHousehold } from '../lib/household';
import { useGlobalHotkeys } from '../lib/hotkeys';
import { useLiveUpdates } from '../lib/live';
import { useIsMobile, useIsNarrow } from '../lib/media';
import { HOME, MOBILE_TABS, NAV, NAV_ITEMS } from '../lib/nav';
import { CommandPalette } from './shell/CommandPalette';
import { ShortcutsHelp } from './shell/ShortcutsHelp';
import { SpaceSwitcher } from './shell/SpaceSwitcher';
import { Avatar, Keys } from './ui/primitives';

function Brand({ onClick }: { onClick?: () => void }) {
  const { t } = useI18n();
  return (
    <Link to={HOME} className="brand" aria-label={t('app.home')} {...(onClick ? { onClick } : {})}>
      <span className="logo" aria-hidden>
        🦀
      </span>
      <span className="brand-name">{t('app.name')}</span>
    </Link>
  );
}

function LiveDot() {
  const { t } = useI18n();
  const { household } = useCurrentHousehold();
  const live = useLiveUpdates(household?.id);
  if (!live) return null;
  return (
    <span className={`live-dot ${live}`} title={t(`live.${live}Hint`)} data-testid="live-status">
      {t(`live.${live}`)}
    </span>
  );
}

function UserMenu() {
  const { t, locale, setLocale } = useI18n();
  const auth = useAuth();
  const email = auth.user?.email ?? '';
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="user-trigger" aria-label={t('user.menu')}>
          <Avatar name={email || '?'} size={32} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="popover menu" align="end" sideOffset={8}>
          <DropdownMenu.Label className="menu-label">
            <span className="muted small">{t('user.signedInAs')}</span>
            <span className="menu-email">{email}</span>
          </DropdownMenu.Label>
          <DropdownMenu.Separator className="menu-sep" />
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => {
              setLocale(locale === 'uk' ? 'en' : 'uk');
            }}
          >
            <Languages size={16} aria-hidden />
            {locale === 'uk' ? 'English' : 'Українська'}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => {
              emit(EVENTS.showChecklist);
            }}
          >
            <ListChecks size={16} aria-hidden />
            {t('checklist.title')}
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => {
              emit(EVENTS.openPalette);
            }}
          >
            <CommandIcon size={16} aria-hidden />
            {t('cmd.title')}
            <Keys keys={['Mod', 'K']} />
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className="menu-item"
            onSelect={() => {
              emit(EVENTS.openShortcuts);
            }}
          >
            <Keyboard size={16} aria-hidden />
            {t('shortcuts.title')}
            <Keys keys={['?']} />
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="menu-sep" />
          <DropdownMenu.Item className="menu-item" onSelect={() => void auth.signOut()}>
            <LogOut size={16} aria-hidden />
            {t('auth.signOut')}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function SideNav({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useI18n();
  return (
    <nav className="side-nav" aria-label={t('nav.main')}>
      {NAV.map((group) => (
        <div key={group.label} className="nav-group">
          <p className="nav-group-label">{t(group.label)}</p>
          <ul>
            {group.items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  className="nav-link"
                  title={`${t(item.label)} — G, ${item.key}`}
                  {...(onNavigate ? { onClick: onNavigate } : {})}
                >
                  <item.icon size={18} aria-hidden />
                  <span>{t(item.label)}</span>
                  <span className="nav-key" aria-hidden>
                    G {item.key}
                  </span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function BottomTabs({ onMore }: { onMore: () => void }) {
  const { t } = useI18n();
  const tabs = NAV_ITEMS.filter((i) => MOBILE_TABS.includes(i.to));
  return (
    <nav className="bottom-tabs" aria-label={t('nav.quick')}>
      {tabs.map((item) => (
        <NavLink key={item.to} to={item.to} className="bottom-tab">
          <item.icon size={20} aria-hidden />
          <span>{t(item.label)}</span>
        </NavLink>
      ))}
      <button type="button" className="bottom-tab" onClick={onMore}>
        <MoreHorizontal size={20} aria-hidden />
        <span>{t('nav.more')}</span>
      </button>
    </nav>
  );
}

export function Layout() {
  const { t } = useI18n();
  const location = useLocation();
  const narrow = useIsNarrow();
  const mobile = useIsMobile();
  const [drawer, setDrawer] = useState(false);
  const navigate = useNavigate();
  useGlobalHotkeys();
  // «Нова операція» з будь-якої сторінки: форма живе на сторінці операцій.
  useEffect(
    () =>
      on(EVENTS.newTransaction, () => {
        if (location.pathname !== '/transactions') void navigate('/transactions?new=1');
      }),
    [location.pathname, navigate],
  );
  // Перехід на іншу сторінку закриває drawer (коригування стану під час рендеру, без ефекту).
  const [drawerPath, setDrawerPath] = useState(location.pathname);
  if (drawerPath !== location.pathname) {
    setDrawerPath(location.pathname);
    setDrawer(false);
  }
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [drawer]);
  const close = () => {
    setDrawer(false);
  };
  const hidden = narrow && !drawer;
  return (
    <div className={`shell ${drawer ? 'drawer-open' : ''}`}>
      <a href="#main" className="skip-link">
        {t('nav.skip')}
      </a>
      <aside
        className="sidebar"
        id="sidebar"
        aria-label={t('nav.sidebar')}
        {...(hidden ? { inert: true, 'aria-hidden': true } : {})}
      >
        <div className="sidebar-head">
          <Brand {...(narrow ? { onClick: close } : {})} />
          {narrow && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('common.close')}
              onClick={close}
            >
              <X size={20} aria-hidden />
            </button>
          )}
        </div>
        <SpaceSwitcher />
        <SideNav {...(narrow ? { onNavigate: close } : {})} />
        <div className="sidebar-foot">
          <button
            type="button"
            className="ghost sm"
            onClick={() => {
              emit(EVENTS.openShortcuts);
            }}
          >
            <Keyboard size={16} aria-hidden />
            {t('shortcuts.title')}
            <Keys keys={['?']} />
          </button>
        </div>
      </aside>
      {drawer && <div className="drawer-backdrop" onClick={close} aria-hidden />}
      <div className="shell-main">
        <header className="topbar">
          <button
            type="button"
            className="icon-btn menu-btn"
            aria-label={t('nav.menu')}
            aria-controls="sidebar"
            aria-expanded={drawer}
            onClick={() => {
              setDrawer(true);
            }}
          >
            <Menu size={20} aria-hidden />
          </button>
          <div className="topbar-brand">
            <Brand />
          </div>
          <button
            type="button"
            className="search-trigger"
            onClick={() => {
              emit(EVENTS.openPalette);
            }}
          >
            <Search size={16} aria-hidden />
            <span className="search-trigger-text">{t('cmd.placeholderShort')}</span>
            <Keys keys={['Mod', 'K']} />
          </button>
          <div className="topbar-right">
            <LiveDot />
            <button
              type="button"
              className="primary quick-add"
              title={`${t('tx.new')} — N`}
              aria-label={t('tx.new')}
              onClick={() => {
                emit(EVENTS.newTransaction);
              }}
            >
              <Plus size={16} aria-hidden />
              <span className="quick-add-text">{t('tx.addShort')}</span>
            </button>
            <UserMenu />
          </div>
        </header>
        <main className="content" id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
      {mobile && (
        <BottomTabs
          onMore={() => {
            setDrawer(true);
          }}
        />
      )}
      <CommandPalette />
      <ShortcutsHelp />
    </div>
  );
}
