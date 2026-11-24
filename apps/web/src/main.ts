// Каркас web-дашборду (фаза 0). UI-фреймворк і сторінки з'являться у фазі 2.
import { DEFAULT_HOUSEHOLD_SETTINGS, formatMoney, money } from '@crab/core';

export function appInfo(): string {
  return `Crab web — базова валюта ${DEFAULT_HOUSEHOLD_SETTINGS.baseCurrency}, приклад: ${formatMoney(money(125000n))}`;
}
