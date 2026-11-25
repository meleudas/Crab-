import type { RateBucket } from './rate-limits.js';
import { isCurrencyCode } from '../money/currency.js';
import { assertMonthStartDay } from '../time/period.js';
import { isValidTimeZone, DEFAULT_TIME_ZONE } from '../time/timezone.js';
import { ValidationError } from './errors.js';
import type { Household } from './model.js';
import type { DestructiveCredentials } from './destructive.js';
import type { FinanceRepository, HouseholdPatchRecord, NotificationPrefsRecord } from './ports.js';

function required(value: string, field: string, max: number): string {
  const v = value.trim().replace(/\s+/g, ' ');
  if (v === '') throw new ValidationError(field, 'required');
  if (v.length > max) throw new ValidationError(field, 'too_long');
  return v;
}

function checkMonthStartDay(day: number): number {
  try {
    return assertMonthStartDay(day);
  } catch {
    throw new ValidationError('monthStartDay', 'invalid');
  }
}

export function createHouseholdService(repo: FinanceRepository) {
  return {
    list: () => repo.listHouseholds(),

    /** Поточний household: позначений у user_preferences, інакше перший активний. */
    async current(): Promise<Household | null> {
      const all = (await repo.listHouseholds()).filter((h) => h.deletedAt === null);
      return all.find((h) => h.isCurrent) ?? all[0] ?? null;
    },

    async create(input: {
      name: string;
      displayName: string;
      baseCurrency?: string;
      timeZone?: string;
      locale?: 'uk' | 'en';
      monthStartDay?: number;
    }): Promise<string> {
      const baseCurrency = (input.baseCurrency ?? 'UAH').toUpperCase();
      if (!isCurrencyCode(baseCurrency)) throw new ValidationError('baseCurrency', 'invalid');
      const timeZone = input.timeZone ?? DEFAULT_TIME_ZONE;
      if (!isValidTimeZone(timeZone)) throw new ValidationError('timeZone', 'invalid');
      return repo.createHousehold({
        name: required(input.name, 'name', 100),
        displayName: required(input.displayName, 'displayName', 64),
        baseCurrency,
        timeZone,
        locale: input.locale ?? 'uk',
        monthStartDay: checkMonthStartDay(input.monthStartDay ?? 1),
      });
    },

    async updateSettings(
      householdId: string,
      input: { name?: string; timeZone?: string; locale?: 'uk' | 'en'; monthStartDay?: number },
    ): Promise<void> {
      const patch: HouseholdPatchRecord = {};
      if (input.name !== undefined) patch.name = required(input.name, 'name', 100);
      if (input.timeZone !== undefined) {
        if (!isValidTimeZone(input.timeZone)) throw new ValidationError('timeZone', 'invalid');
        patch.timeZone = input.timeZone;
      }
      if (input.locale !== undefined) patch.locale = input.locale;
      if (input.monthStartDay !== undefined)
        patch.monthStartDay = checkMonthStartDay(input.monthStartDay);
      await repo.updateHousehold(householdId, patch);
    },

    switchTo: (householdId: string) => repo.setCurrentHousehold(householdId),
    remove: (_householdId: string, creds: DestructiveCredentials) =>
      repo.executeDestructive(creds.id, creds).then(() => undefined),
    removeMember: (_householdId: string, _userId: string, creds: DestructiveCredentials) =>
      repo.executeDestructive(creds.id, creds).then(() => undefined),
    restore: (householdId: string) => repo.restoreHousehold(householdId),
    invite: (householdId: string) => repo.createInvite(householdId),
    members: (householdId: string) => repo.listMembers(householdId),
    /** Мої налаштування в household: роль, ім'я, рахунок бота за замовчуванням. */
    settings: (householdId: string) => repo.memberSettings(householdId),

    /** Моє імʼя в household — так мене бачать інші учасники. */
    async setMyDisplayName(householdId: string, displayName: string): Promise<void> {
      await repo.setMyDisplayName(householdId, required(displayName, 'displayName', 64));
    },

    /** Рахунок, який бот бере, якщо в повідомленні рахунок не вказано (null — скинути). */
    async setDefaultAccount(householdId: string, accountId: string | null): Promise<void> {
      if (accountId !== null) {
        const account = (await repo.listAccounts(householdId)).find((a) => a.id === accountId);
        if (!account || account.archived) throw new ValidationError('accountId', 'not_found');
      }
      await repo.setDefaultAccount(householdId, accountId);
    },

    /** Алерти бюджетів у Telegram для мене в цьому household. */
    setBudgetNotifications: (householdId: string, enabled: boolean) =>
      repo.setBudgetNotifications(householdId, enabled),
    /** Фаза 7: алерти (бюджети й ціни), нагадування про платежі, щотижневий дайджест. */
    setNotificationPrefs: (householdId: string, prefs: NotificationPrefsRecord) =>
      repo.setNotificationPrefs(householdId, prefs),

    /** Витрати household на AI сьогодні і денний ліміт (фаза 6). */
    aiUsage: (householdId: string) => repo.aiUsageToday(householdId),

    /** Денний ліміт витрат на AI, USD (лише owner; 0 — AI вимкнено). */
    async setAiDailyLimit(householdId: string, limitUsd: number): Promise<void> {
      if (!Number.isFinite(limitUsd) || limitUsd < 0 || limitUsd > 1000)
        throw new ValidationError('aiDailyLimit', 'invalid');
      await repo.setAiDailyLimit(householdId, Math.round(limitUsd * 100) / 100);
    },

    /**
     * Фаза 10: врахувати подію в ліміті частоти household (`bot` — повідомлення боту, `ai` — запити
     * до моделі). allowed = false — подію відхилено, retryAfterSec — коли можна знову.
     */
    consumeRate: (householdId: string, bucket: RateBucket) =>
      repo.consumeRateLimit(householdId, bucket),

    async acceptInvite(token: string, displayName: string): Promise<string> {
      const t = token.trim();
      if (!/^[0-9a-f]{32,64}$/i.test(t)) throw new ValidationError('token', 'invalid');
      return repo.acceptInvite(t, required(displayName, 'displayName', 64));
    },
  };
}

export type HouseholdService = ReturnType<typeof createHouseholdService>;
