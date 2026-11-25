import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { EVENTS, emit } from './commands';
import { isTypingTarget } from './media';
import { NAV_ITEMS } from './nav';

/**
 * Глобальні гарячі клавіші. Літери — за KeyboardEvent.code, тож працюють і в українській
 * розкладці. Під час набору в полях вводу нічого не спрацьовує (крім Ctrl/⌘+K).
 */
export function useGlobalHotkeys(): void {
  const navigate = useNavigate();
  const pendingG = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyK') {
        e.preventDefault();
        emit(EVENTS.openPalette);
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      // Відкритий діалог чи поповер обробляє клавіші сам.
      if (document.querySelector('[role="dialog"], [data-radix-popper-content-wrapper]')) return;

      if (Date.now() - pendingG.current < 1200) {
        pendingG.current = 0;
        const item = NAV_ITEMS.find((i) => e.code === `Key${i.key}`);
        if (item) {
          e.preventDefault();
          void navigate(item.to);
        }
        return;
      }
      if (e.code === 'Slash' && e.shiftKey) {
        e.preventDefault();
        emit(EVENTS.openShortcuts);
        return;
      }
      if (e.shiftKey) return;
      switch (e.code) {
        case 'KeyG':
          pendingG.current = Date.now();
          return;
        case 'KeyN':
          e.preventDefault();
          emit(EVENTS.newTransaction);
          return;
        case 'KeyF':
          e.preventDefault();
          emit(EVENTS.openFilters, { focus: 'first' });
          return;
        case 'Slash':
          e.preventDefault();
          emit(EVENTS.openFilters, { focus: 'search' });
          return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [navigate]);
}

/** Стрілки ↑/↓ (Home/End) між елементами `[data-nav-item]` усередині контейнера. */
export function arrowNav(e: React.KeyboardEvent<HTMLElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  if (isTypingTarget(e.target)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-nav-item]'));
  if (items.length === 0) return;
  e.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? items.length - 1
        : Math.min(items.length - 1, Math.max(0, index + (e.key === 'ArrowDown' ? 1 : -1)));
  items[next]?.focus();
}
