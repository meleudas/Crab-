import {
  GripVertical,
  Link2,
  Minimize2,
  PanelLeft,
  PanelRight,
  PictureInPicture2,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useI18n } from '../../i18n';
import { useAuth } from '../../lib/auth';
import { EVENTS, on } from '../../lib/commands';
import { readStored, useIsMobile, writeStored } from '../../lib/media';

export type PanelMode = 'left' | 'right' | 'float';

export interface PanelState {
  mode: PanelMode;
  open: boolean;
  x: number;
  y: number;
}

const DEFAULT_STATE: PanelState = { mode: 'right', open: false, x: 0, y: 96 };
/** Відстань до краю екрана, ближче за яку панель «прилипає» (док). */
export const SNAP_PX = 96;
const PANEL_W = 340;

export function snapMode(x: number, width: number, viewport: number): PanelMode {
  if (x <= SNAP_PX) return 'left';
  if (x + width >= viewport - SNAP_PX) return 'right';
  return 'float';
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), Math.max(min, max));
}

const listeners = new Map<string, Set<() => void>>();
const cache = new Map<string, PanelState>();

function readPanel(key: string): PanelState {
  let v = cache.get(key);
  if (!v) {
    v = readStored(key, DEFAULT_STATE);
    cache.set(key, v);
  }
  return v;
}

/** Стан панелі з памʼяттю в localStorage для кожного користувача й сторінки (спільний для кнопки й панелі). */
export function usePanelState(id: string) {
  const { user } = useAuth();
  const key = `crabs.filterPanel.${id}.${user?.id ?? 'anon'}`;
  const subscribe = useCallback(
    (cb: () => void) => {
      const set = listeners.get(key) ?? new Set();
      set.add(cb);
      listeners.set(key, set);
      return () => {
        set.delete(cb);
      };
    },
    [key],
  );
  const state = useSyncExternalStore(subscribe, () => readPanel(key));
  const set = useCallback(
    (patch: Partial<PanelState>) => {
      const next = { ...readPanel(key), ...patch };
      cache.set(key, next);
      writeStored(key, next);
      listeners.get(key)?.forEach((cb) => {
        cb();
      });
    },
    [key],
  );
  return [state, set] as const;
}

/** Для тестів: забути кеш стану панелей (localStorage очищається окремо). */
export function resetPanelCache(): void {
  cache.clear();
}

/**
 * Панель фільтрів: док ліворуч/праворуч (прилипає, якщо перетягнути до краю), плаваюче вікно
 * (перетягується за заголовок), згортається в язичок біля краю. На мобільному — нижній лист.
 * Сторінка обгортає свій вміст: <FilterLayout …>{список}</FilterLayout>.
 */
export function FilterLayout({
  id,
  title,
  activeCount,
  onReset,
  onCopyLink,
  panel,
  children,
}: {
  id: string;
  title: string;
  activeCount: number;
  onReset: () => void;
  onCopyLink?: () => void;
  panel: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const [state, set] = usePanelState(id);
  const panelRef = useRef<HTMLElement>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; snap: PanelMode } | null>(null);
  const dragStart = useRef<{ dx: number; dy: number } | null>(null);

  const focusInside = (which: 'first' | 'search') => {
    requestAnimationFrame(() => {
      const root = panelRef.current;
      const el =
        which === 'search'
          ? root?.querySelector<HTMLElement>('[data-filter-search]')
          : root?.querySelector<HTMLElement>('.filter-body button, .filter-body input');
      el?.focus();
    });
  };

  useEffect(
    () =>
      on(EVENTS.openFilters, (detail) => {
        set({ open: true });
        focusInside((detail as { focus?: 'first' | 'search' } | undefined)?.focus ?? 'first');
      }),
    [set],
  );

  useEffect(() => {
    if (!state.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (
        document.querySelector(
          '[data-radix-popper-content-wrapper], [role="dialog"]:not(.filter-panel)',
        )
      )
        return;
      if (panelRef.current?.contains(document.activeElement) || mobile) set({ open: false });
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [state.open, mobile, set]);

  const onPointerDown = (e: ReactPointerEvent) => {
    if (mobile || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragStart.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ x: rect.left, y: rect.top, snap: state.mode });
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    if (!dragStart.current) return;
    const x = clamp(e.clientX - dragStart.current.dx, 0, window.innerWidth - PANEL_W);
    const y = clamp(e.clientY - dragStart.current.dy, 64, window.innerHeight - 120);
    setDrag({ x, y, snap: snapMode(x, PANEL_W, window.innerWidth) });
  };
  const onPointerUp = () => {
    if (!dragStart.current || !drag) return;
    dragStart.current = null;
    set(drag.snap === 'float' ? { mode: 'float', x: drag.x, y: drag.y } : { mode: drag.snap });
    setDrag(null);
  };

  const mode: PanelMode | 'sheet' = mobile ? 'sheet' : state.mode;
  const floatingPos =
    drag !== null
      ? { left: drag.x, top: drag.y }
      : mode === 'float'
        ? {
            left: clamp(
              state.x,
              8,
              (typeof window === 'undefined' ? 1440 : window.innerWidth) - PANEL_W - 8,
            ),
            top: clamp(
              state.y,
              72,
              (typeof window === 'undefined' ? 900 : window.innerHeight) - 160,
            ),
          }
        : undefined;

  const panelEl = state.open && (
    <section
      ref={panelRef}
      className={`filter-panel mode-${drag ? 'float' : mode} ${drag ? 'dragging' : ''}`}
      style={floatingPos}
      aria-label={title}
      role={mode === 'sheet' ? 'dialog' : 'region'}
      {...(mode === 'sheet' ? { 'aria-modal': true } : {})}
      data-testid="filter-panel"
    >
      <div
        className="filter-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        title={mobile ? undefined : t('filters.dragHint')}
      >
        {!mobile && <GripVertical size={16} className="muted grip" aria-hidden />}
        <h2>
          {title}
          {activeCount > 0 && <span className="count-badge">{activeCount}</span>}
        </h2>
        <div className="filter-head-actions">
          {!mobile && (
            <>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t('filters.dockLeft')}
                title={t('filters.dockLeft')}
                aria-pressed={state.mode === 'left'}
                onClick={() => {
                  set({ mode: 'left' });
                }}
              >
                <PanelLeft size={16} aria-hidden />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t('filters.float')}
                title={t('filters.float')}
                aria-pressed={state.mode === 'float'}
                onClick={() => {
                  set({
                    mode: 'float',
                    x:
                      state.mode === 'float'
                        ? state.x
                        : Math.round(window.innerWidth / 2 - PANEL_W / 2),
                    y: state.mode === 'float' ? state.y : 120,
                  });
                }}
              >
                <PictureInPicture2 size={16} aria-hidden />
              </button>
              <button
                type="button"
                className="icon-btn sm"
                aria-label={t('filters.dockRight')}
                title={t('filters.dockRight')}
                aria-pressed={state.mode === 'right'}
                onClick={() => {
                  set({ mode: 'right' });
                }}
              >
                <PanelRight size={16} aria-hidden />
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn sm"
            aria-label={t('filters.collapse')}
            title={`${t('filters.collapse')} — Esc`}
            onClick={() => {
              set({ open: false });
            }}
          >
            {mobile ? <X size={18} aria-hidden /> : <Minimize2 size={16} aria-hidden />}
          </button>
        </div>
      </div>
      <div className="filter-body">{panel}</div>
      <div className="filter-foot">
        <button type="button" className="ghost sm" onClick={onReset} disabled={activeCount === 0}>
          <RotateCcw size={14} aria-hidden />
          {t('filters.reset')}
        </button>
        {onCopyLink && (
          <button type="button" className="sm" onClick={onCopyLink}>
            <Link2 size={14} aria-hidden />
            {t('filters.copyLink')}
          </button>
        )}
      </div>
    </section>
  );

  const docked = state.open && !mobile && !drag && (mode === 'left' || mode === 'right');
  return (
    <div
      className={`filter-layout ${docked ? `docked-${mode}` : ''}`}
      data-panel-mode={mode}
      data-panel-open={state.open}
    >
      {drag && drag.snap !== 'float' && <div className={`snap-zone ${drag.snap}`} aria-hidden />}
      {mode === 'sheet' && state.open && (
        <div
          className="sheet-backdrop"
          aria-hidden
          onClick={() => {
            set({ open: false });
          }}
        />
      )}
      {docked && mode === 'left' && panelEl}
      <div className="filter-content">{children}</div>
      {(!docked || mode === 'right') && panelEl}
      {!state.open && !mobile && (
        <button
          type="button"
          className={`filter-tab ${state.mode === 'left' ? 'left' : 'right'}`}
          onClick={() => {
            set({ open: true });
          }}
          aria-label={`${t('filters.open')}${activeCount ? ` (${String(activeCount)})` : ''}`}
          title={`${t('filters.open')} — F`}
        >
          <SlidersHorizontal size={16} aria-hidden />
          <span>{t('filters.title')}</span>
          {activeCount > 0 && <span className="count-badge">{activeCount}</span>}
        </button>
      )}
    </div>
  );
}

/** Кнопка «Фільтри (n)» для тулбара сторінки. */
export function FilterButton({ id, count }: { id: string; count: number }) {
  const { t } = useI18n();
  const [state, set] = usePanelState(id);
  return (
    <button
      type="button"
      className={state.open ? 'toolbar-btn active' : 'toolbar-btn'}
      aria-expanded={state.open}
      title={`${t('filters.title')} — F`}
      onClick={() => {
        set({ open: !state.open });
      }}
    >
      <SlidersHorizontal size={16} aria-hidden />
      {t('filters.title')}
      {count > 0 && <span className="count-badge">{count}</span>}
    </button>
  );
}
