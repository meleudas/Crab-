import {
  type FinanceServices,
  type InstantInput,
  NotFoundError,
  createFinanceServices,
  createMemoryRepository,
} from '@crab/core';
import { type DraftStore, createMemoryDraftStore } from './drafts.js';

/** Сесія від імені привʼязаного користувача: ті самі сервіси ядра, що й у web. */
export interface BotSession {
  readonly userId: string;
  readonly services: FinanceServices;
  readonly drafts: DraftStore;
}

/**
 * Усе, що боту потрібно від бекенда. Реалізації: Supabase (прод) і памʼять (тести).
 * Методи без сесії — службові (service_role), решта — під RLS користувача.
 */
export interface BotBackend {
  /** true — апдейт новий; false — уже оброблений (повторна доставка вебхука). */
  claimUpdate(updateId: number): Promise<boolean>;
  /** Обробка впала — дозволити Telegram повторити. */
  releaseUpdate(updateId: number): Promise<void>;
  /** Одноразовий токен із web (TTL 10 хв) → привʼязка. NotFoundError, якщо токен недійсний. */
  consumeLinkToken(token: string, telegramUserId: number, username: string | null): Promise<void>;
  /** Користувач Crab за Telegram id або null, якщо не привʼязаний. */
  resolveUser(telegramUserId: number): Promise<string | null>;
  session(userId: string): Promise<BotSession>;
}

/**
 * Бекенд у памʼяті для тестів: один користувач, сервіси поверх memory-репозиторію ядра.
 * Токени привʼязки видає `services.telegram.createLink` так само, як у web.
 */
export function createMemoryBotBackend(
  options: {
    userId?: string;
    fxRates?: Record<string, string>;
    clock?: () => InstantInput;
  } = {},
) {
  const userId = options.userId ?? 'user-1';
  const repo = createMemoryRepository({
    userId,
    ...(options.fxRates ? { fxRates: options.fxRates } : {}),
  });
  const services = options.clock
    ? createFinanceServices(repo, options.clock)
    : createFinanceServices(repo);
  const drafts = createMemoryDraftStore();
  const claimed = new Set<number>();
  const links = new Map<number, string>();
  const backend: BotBackend = {
    claimUpdate(updateId) {
      if (claimed.has(updateId)) return Promise.resolve(false);
      claimed.add(updateId);
      return Promise.resolve(true);
    },
    releaseUpdate(updateId) {
      claimed.delete(updateId);
      return Promise.resolve();
    },
    consumeLinkToken(token, telegramUserId, username) {
      try {
        repo.linkTelegram(token, username);
      } catch {
        return Promise.reject(new NotFoundError('Link token is invalid or expired'));
      }
      links.set(telegramUserId, userId);
      return Promise.resolve();
    },
    resolveUser: (telegramUserId) => Promise.resolve(links.get(telegramUserId) ?? null),
    session: () => Promise.resolve({ userId, services, drafts }),
  };
  return { backend, repo, services, drafts, links };
}
