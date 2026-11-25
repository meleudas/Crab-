import type { Household } from '@crab/core';
import * as Popover from '@radix-ui/react-popover';
import { useQueries } from '@tanstack/react-query';
import { Check, ChevronsUpDown, LogIn, Plus } from 'lucide-react';
import { type KeyboardEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { useI18n } from '../../i18n';
import { useCurrentHousehold, useHouseholds, useSwitchHousehold } from '../../lib/household';
import { keys } from '../../lib/queries';
import { useServices } from '../../lib/services';
import { Avatar } from '../ui/primitives';

/** Перемикач бюджетів (спільних просторів): аватар, роль, кількість учасників, створити/приєднатися. */
export function SpaceSwitcher() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const services = useServices();
  const { data } = useHouseholds();
  const { household } = useCurrentHousehold();
  const switchTo = useSwitchHousehold();
  const [open, setOpen] = useState(false);
  const spaces = (data ?? []).filter((h) => h.deletedAt === null);
  const members = useQueries({
    queries: spaces.map((h) => ({
      queryKey: keys.members(h.id),
      queryFn: () => services.households.members(h.id),
      enabled: open || h.id === household?.id,
      staleTime: 60_000,
    })),
  });
  const countOf = (i: number) => members[i]?.data?.length;
  const role = (h: Household) => t(h.role === 'owner' ? 'settings.owner' : 'settings.member');
  const currentIndex = spaces.findIndex((h) => h.id === household?.id);
  const currentCount = countOf(currentIndex);

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-menu-item]'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="space-trigger"
          data-testid="space-switcher"
          aria-label={t('space.switch')}
          title={t('space.switch')}
        >
          <Avatar name={household?.name ?? '?'} size={36} />
          <span className="space-trigger-text">
            <span className="space-name">{household?.name}</span>
            <span className="space-meta">
              {household ? role(household) : ''}
              {currentCount !== undefined ? ` · ${t('space.members', { n: currentCount })}` : ''}
            </span>
          </span>
          <ChevronsUpDown size={16} className="muted" aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="popover space-popover"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            const el = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(
              '[aria-current="true"], [data-menu-item]',
            );
            el?.focus();
          }}
        >
          <div className="popover-title">{t('space.yours')}</div>
          <div role="menu" aria-label={t('space.yours')} onKeyDown={onListKey}>
            {spaces.map((h, i) => {
              const current = h.id === household?.id;
              const n = countOf(i);
              return (
                <button
                  key={h.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={current}
                  aria-current={current || undefined}
                  data-menu-item
                  className="space-item"
                  onClick={() => {
                    setOpen(false);
                    if (!current) switchTo.mutate(h.id);
                  }}
                >
                  <Avatar name={h.name} size={32} />
                  <span className="space-trigger-text">
                    <span className="space-name">{h.name}</span>
                    <span className="space-meta">
                      {role(h)}
                      {n !== undefined ? ` · ${t('space.members', { n })}` : ''}
                    </span>
                  </span>
                  {current && <Check size={16} className="accent" aria-hidden />}
                </button>
              );
            })}
            <div className="menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              data-menu-item
              className="space-item action"
              onClick={() => {
                setOpen(false);
                void navigate('/households/new');
              }}
            >
              <span className="space-action-icon">
                <Plus size={16} aria-hidden />
              </span>
              {t('switcher.new')}
            </button>
            <button
              type="button"
              role="menuitem"
              data-menu-item
              className="space-item action"
              onClick={() => {
                setOpen(false);
                void navigate('/households/new?join=1');
              }}
            >
              <span className="space-action-icon">
                <LogIn size={16} aria-hidden />
              </span>
              {t('space.join')}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
