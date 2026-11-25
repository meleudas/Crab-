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
