import { ValidationError } from './errors.js';
import type { TelegramLink } from './model.js';
import type { FinanceRepository } from './ports.js';

/**
 * Прив'язка Telegram з web (SPEC M1): одноразовий токен (TTL 10 хв) → deep-link
 * `https://t.me/<bot>?start=<token>`. Сам токен споживає бот (service_role).
 */
export function createTelegramService(repo: FinanceRepository) {
  return {
    async createLink(
      householdId: string,
      botUsername: string,
    ): Promise<{ token: string; url: string; expiresAt: string }> {
      const name = botUsername.trim().replace(/^@/, '');
      if (!/^[A-Za-z0-9_]{5,64}$/.test(name)) throw new ValidationError('botUsername', 'invalid');
      const { token, expiresAt } = await repo.createTelegramLinkToken(householdId);
      return { token, url: `https://t.me/${name}?start=${token}`, expiresAt };
    },
    current: (): Promise<TelegramLink | null> => repo.getTelegramLink(),
    unlink: (linkId: string) => repo.revokeTelegramLink(linkId),
  };
}

export type TelegramService = ReturnType<typeof createTelegramService>;
