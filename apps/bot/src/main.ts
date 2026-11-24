// Каркас Telegram-бота (фаза 0). Логіка бота — у фазі 4.
import { DEFAULT_HOUSEHOLD_SETTINGS, today } from '@crab/core';

export function botInfo(): string {
  return `Crab bot — таймзона ${DEFAULT_HOUSEHOLD_SETTINGS.timeZone}, сьогодні ${today()}`;
}
