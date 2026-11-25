import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

// Recharts (ResponsiveContainer) потребує ResizeObserver, якого немає в jsdom.
if (!('ResizeObserver' in globalThis)) {
  class ResizeObserverStub {
    observe(): void {
      /* jsdom: розміри не змінюються */
    }
    unobserve(): void {
      /* — */
    }
    disconnect(): void {
      /* — */
    }
  }
  Object.assign(globalThis, { ResizeObserver: ResizeObserverStub });
}

// Стан панелі фільтрів кешується в модулі — скидаємо між тестами разом із localStorage.
afterEach(async () => {
  const { resetPanelCache } = await import('../components/ui/FilterPanel');
  resetPanelCache();
});

// cmdk прокручує активний пункт; у jsdom scrollIntoView немає.
if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = function scrollIntoView(): void {
    /* jsdom: прокрутки немає */
  };
}
