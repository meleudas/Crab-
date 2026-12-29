import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';

// Фікстури web-тестів датовані листопадом 2026; UI бере «сьогодні» з Date.now / Temporal.Now.
const TEST_NOW_MS = Date.parse('2026-11-24T08:00:00Z');
const RealDate = Date;

class FrozenDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(TEST_NOW_MS);
    else super(...(args as ConstructorParameters<DateConstructor>));
  }

  static override now(): number {
    return TEST_NOW_MS;
  }
}

beforeAll(() => {
  globalThis.Date = FrozenDate as DateConstructor;
});

afterAll(() => {
  globalThis.Date = RealDate;
});

configure({ asyncUtilTimeout: 10_000 });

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
