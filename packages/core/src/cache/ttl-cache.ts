/**
 * In-memory кеш з TTL для одного isolate (Edge Function або Node-процес).
 * Повторні читання того ж ключа в межах TTL не ходять у БД; паралельні
 * промахи ділять один in-flight запит (дедуп).
 */
export interface TtlCacheOptions {
  /** Максимум записів; найстарші за часом додавання витісняються. */
  readonly max?: number;
  readonly now?: () => number;
}

interface Entry {
  value: unknown;
  expiresAt: number;
}

const DEFAULT_MAX = 500;

export class TtlCache {
  private readonly data = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly max: number;
  private readonly now: () => number;

  constructor(options: TtlCacheOptions = {}) {
    this.max = options.max ?? DEFAULT_MAX;
    this.now = options.now ?? Date.now;
  }

  get(key: string): unknown {
    const entry = this.data.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: unknown, ttlMs: number): void {
    if (ttlMs <= 0) {
      this.data.delete(key);
      return;
    }
    if (this.data.has(key)) this.data.delete(key);
    while (this.data.size >= this.max) {
      const oldest = this.data.keys().next().value;
      if (oldest === undefined) break;
      this.data.delete(oldest);
    }
    this.data.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  delete(key: string): void {
    this.data.delete(key);
  }

  /** Видаляє всі ключі, що починаються з префікса (наприклад `categories:hid`). */
  deletePrefix(prefix: string): void {
    for (const key of this.data.keys()) if (key.startsWith(prefix)) this.data.delete(key);
  }

  /**
   * Повертає кешоване значення або виконує `load`. Одночасні виклики з тим самим
   * ключем чекають на один `load` (дедуплікація запитів).
   */
  async getOrSet<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.get(key);
    if (hit !== undefined) return hit as T;
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const promise = load()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }

  get size(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
    this.inflight.clear();
  }
}

/** Типові TTL для стабільних довідників на Edge (категорії, правила, курси НБУ). */
export const LOOKUP_TTL = {
  categories: 60_000,
  rules: 60_000,
  accounts: 30_000,
  settings: 30_000,
  households: 30_000,
  /** Курси НБУ оновлюються раз-два на добу; 1 год — із запасом до наступного імпорту. */
  nbuRates: 60 * 60_000,
} as const;
