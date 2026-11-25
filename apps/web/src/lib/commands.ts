/** Глобальні команди застосунку (гарячі клавіші, палітра) — через події window. */
export const EVENTS = {
  newTransaction: 'crabs:new-transaction',
  openFilters: 'crabs:open-filters',
  openPalette: 'crabs:open-palette',
  openShortcuts: 'crabs:open-shortcuts',
  showChecklist: 'crabs:show-checklist',
} as const;

export type AppEvent = (typeof EVENTS)[keyof typeof EVENTS];

export function emit(event: AppEvent, detail?: unknown): void {
  window.dispatchEvent(new CustomEvent(event, { detail }));
}

export function on(event: AppEvent, handler: (detail: unknown) => void): () => void {
  const listener = (e: Event) => {
    handler((e as CustomEvent).detail);
  };
  window.addEventListener(event, listener);
  return () => {
    window.removeEventListener(event, listener);
  };
}
