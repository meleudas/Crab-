import { Command } from 'cmdk';
import { Filter, Keyboard, Languages, ListChecks, LogIn, LogOut, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useI18n } from '../../i18n';
import { useAuth } from '../../lib/auth';
import { EVENTS, emit, on } from '../../lib/commands';
import { useCurrentHousehold, useHouseholds, useSwitchHousehold } from '../../lib/household';
import { NAV_ITEMS } from '../../lib/nav';
import { Avatar, Keys, Modal } from '../ui/primitives';

function Item({
  value,
  keywords,
  icon,
  label,
  keys,
  onSelect,
}: {
  value: string;
  keywords?: string[];
  icon: ReactNode;
  label: string;
  keys?: string[];
  onSelect: () => void;
}) {
  return (
    <Command.Item
      value={value}
      {...(keywords ? { keywords } : {})}
      onSelect={onSelect}
      className="cmd-item"
    >
      <span className="cmd-icon" aria-hidden>
        {icon}
      </span>
      <span className="cmd-label">{label}</span>
      {keys && <Keys keys={keys} />}
    </Command.Item>
  );
}

/** Палітра команд (Ctrl/⌘+K): перехід, дії, перемикання бюджету. */
export function CommandPalette() {
  const { t, locale, setLocale } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useAuth();
  const { data } = useHouseholds();
  const { household } = useCurrentHousehold();
  const switchTo = useSwitchHousehold();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  useEffect(
    () =>
      on(EVENTS.openPalette, () => {
        setSearch('');
        setOpen(true);
      }),
    [],
  );
  const run = (fn: () => void) => () => {
    setOpen(false);
    // Після закриття діалогу — щоб фокус і події йшли вже на сторінку.
    setTimeout(fn, 0);
  };
  const spaces = (data ?? []).filter((h) => h.deletedAt === null);
  return (
    <Modal open={open} onOpenChange={setOpen} title={t('cmd.title')} hideTitle size="md">
      <Command label={t('cmd.title')} className="cmd" loop>
        <Command.Input
          value={search}
          onValueChange={setSearch}
          placeholder={t('cmd.placeholder')}
          className="cmd-input"
          aria-label={t('cmd.placeholder')}
        />
        <Command.List className="cmd-list">
          <Command.Empty className="cmd-empty">{t('ui.nothingFound')}</Command.Empty>
          <Command.Group heading={t('cmd.actions')} className="cmd-group">
            <Item
              value="new-transaction"
              keywords={[t('tx.new'), 'нова операція', 'new']}
              icon={<Plus size={16} />}
              label={t('tx.new')}
              keys={['N']}
              onSelect={run(() => {
                emit(EVENTS.newTransaction);
              })}
            />
            {location.pathname === '/transactions' && (
              <Item
                value="filters"
                keywords={[t('filters.title')]}
                icon={<Filter size={16} />}
                label={t('filters.open')}
                keys={['F']}
                onSelect={run(() => {
                  emit(EVENTS.openFilters);
                })}
              />
            )}
            <Item
              value="checklist"
              keywords={[t('checklist.title')]}
              icon={<ListChecks size={16} />}
              label={t('checklist.title')}
              onSelect={run(() => {
                emit(EVENTS.showChecklist);
              })}
            />
            <Item
              value="shortcuts"
              keywords={[t('shortcuts.title')]}
              icon={<Keyboard size={16} />}
              label={t('shortcuts.title')}
              keys={['?']}
              onSelect={run(() => {
                emit(EVENTS.openShortcuts);
              })}
            />
            <Item
              value="language"
              keywords={['мова', 'language', 'english', 'українська']}
              icon={<Languages size={16} />}
              label={locale === 'uk' ? 'English' : 'Українська'}
              onSelect={run(() => {
                setLocale(locale === 'uk' ? 'en' : 'uk');
              })}
            />
            <Item
              value="sign-out"
              keywords={[t('auth.signOut')]}
              icon={<LogOut size={16} />}
              label={t('auth.signOut')}
              onSelect={run(() => void auth.signOut())}
            />
          </Command.Group>
          <Command.Group heading={t('cmd.navigate')} className="cmd-group">
            {NAV_ITEMS.map((item) => (
              <Item
                key={item.to}
                value={`go-${item.to}`}
                keywords={[t(item.label)]}
                icon={<item.icon size={16} />}
                label={t(item.label)}
                keys={['G', item.key]}
                onSelect={run(() => void navigate(item.to))}
              />
            ))}
          </Command.Group>
          <Command.Group heading={t('space.switch')} className="cmd-group">
            {spaces.map((h) => (
              <Item
                key={h.id}
                value={`space-${h.id}`}
                keywords={[h.name]}
                icon={<Avatar name={h.name} size={20} />}
                label={h.id === household?.id ? `${h.name} ✓` : h.name}
                onSelect={run(() => {
                  if (h.id !== household?.id) switchTo.mutate(h.id);
                })}
              />
            ))}
            <Item
              value="space-new"
              keywords={[t('switcher.new')]}
              icon={<Plus size={16} />}
              label={t('switcher.new')}
              onSelect={run(() => void navigate('/households/new'))}
            />
            <Item
              value="space-join"
              keywords={[t('space.join')]}
              icon={<LogIn size={16} />}
              label={t('space.join')}
              onSelect={run(() => void navigate('/households/new?join=1'))}
            />
          </Command.Group>
        </Command.List>
      </Command>
    </Modal>
  );
}
