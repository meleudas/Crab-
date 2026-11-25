import {
  ArrowLeftRight,
  CalendarClock,
  ChartPie,
  FolderTree,
  Gauge,
  type LucideIcon,
  ReceiptText,
  ScanLine,
  Settings,
  Sparkles,
  Target,
  Wallet,
} from 'lucide-react';
import type { MessageKey } from '../i18n/uk';

export interface NavItem {
  to: string;
  label: MessageKey;
  icon: LucideIcon;
  /** Гаряча клавіша переходу: G, потім ця літера (KeyboardEvent.code → `Key${letter}`). */
  key: string;
}

export interface NavGroup {
  label: MessageKey;
  items: NavItem[];
}

/** Головна сторінка (лого веде сюди). */
export const HOME = '/transactions';

export const NAV: NavGroup[] = [
  {
    label: 'nav.group.overview',
    items: [
      { to: '/transactions', label: 'nav.transactions', icon: ReceiptText, key: 'T' },
      { to: '/analytics', label: 'nav.analytics', icon: ChartPie, key: 'A' },
      { to: '/advisor', label: 'nav.advisor', icon: Sparkles, key: 'I' },
    ],
  },
  {
    label: 'nav.group.money',
    items: [
      { to: '/accounts', label: 'nav.accounts', icon: Wallet, key: 'R' },
      { to: '/transfers', label: 'nav.transfers', icon: ArrowLeftRight, key: 'X' },
      { to: '/receipts', label: 'nav.receipts', icon: ScanLine, key: 'E' },
    ],
  },
  {
    label: 'nav.group.planning',
    items: [
      { to: '/budgets', label: 'nav.budgets', icon: Gauge, key: 'L' },
      { to: '/goals', label: 'nav.goals', icon: Target, key: 'O' },
      { to: '/payments', label: 'nav.payments', icon: CalendarClock, key: 'P' },
    ],
  },
  {
    label: 'nav.group.setup',
    items: [
      { to: '/categories', label: 'nav.categories', icon: FolderTree, key: 'C' },
      { to: '/settings', label: 'nav.settings', icon: Settings, key: 'S' },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((g) => g.items);

/** Нижня панель на мобільному: найчастіші розділи (решта — у меню). */
export const MOBILE_TABS = ['/transactions', '/analytics', '/accounts', '/budgets'];
