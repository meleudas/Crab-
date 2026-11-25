import { useEffect, useState } from 'react';

/** Брейкпоінти дизайн-системи (мобільний 360+, планшет 768+, десктоп 1024+, широкий 1440+). */
export const BREAKPOINTS = { tablet: 768, desktop: 1024, wide: 1440 } as const;

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(query).matches
    : false;
}

/** true, коли медіазапит збігається. У jsdom (без matchMedia) — завжди false. */
export function useMediaQuery(query: string): boolean {
  const [value, setValue] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = () => {
      setValue(mql.matches);
    };
    onChange();
    mql.addEventListener('change', onChange);
    return () => {
      mql.removeEventListener('change', onChange);
    };
  }, [query]);
  return value;
}

export const useIsMobile = () => useMediaQuery(`(max-width: ${String(BREAKPOINTS.tablet - 1)}px)`);
export const useIsNarrow = () => useMediaQuery(`(max-width: ${String(BREAKPOINTS.desktop - 1)}px)`);

/** JSON у localStorage з безпечним fallback (приватний режим, битий JSON). */
export function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...(JSON.parse(raw) as T) } : fallback;
  } catch {
    return fallback;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* сховище недоступне — просто не памʼятаємо */
  }
}

/** Чи фокус у полі вводу (гарячі клавіші тоді не спрацьовують). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range'].includes(type);
  }
  return false;
}

/** scrollIntoView, якого немає в jsdom. */
export function scrollIntoViewSafe(
  el: Element | null | undefined,
  opts?: ScrollIntoViewOptions,
): void {
  const target = el as { scrollIntoView?: (o?: ScrollIntoViewOptions) => void } | null | undefined;
  if (typeof target?.scrollIntoView === 'function') target.scrollIntoView(opts);
}

/** Копіює текст у буфер; false — якщо Clipboard API недоступний або заборонений. */
export async function copyText(text: string): Promise<boolean> {
  const clip = (navigator as { clipboard?: Clipboard }).clipboard;
  if (!clip) return false;
  try {
    await clip.writeText(text);
    return true;
  } catch {
    return false;
  }
}
