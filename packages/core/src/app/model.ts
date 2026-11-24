import type { HouseholdSettings } from '../household.js';
import type { CurrencyCode } from '../money/currency.js';
import type { Money } from '../money/money.js';
import type { LocalDate } from '../time/local-date.js';

/** Доменні моделі прикладного шару (не рядки БД). Гроші — Money, дати — ISO / LocalDate. */

export type HouseholdRole = 'owner' | 'member';
export type AccountType = 'cash' | 'card' | 'bank' | 'savings' | 'debt';
export type CategoryKind = 'expense' | 'income';
export type TransactionType = 'expense' | 'income';
export type TransactionSource = 'manual' | 'telegram_text' | 'receipt' | 'import';

export const ACCOUNT_TYPES: readonly AccountType[] = ['card', 'cash', 'bank', 'savings', 'debt'];

export interface Household {
  readonly id: string;
  readonly name: string;
  readonly role: HouseholdRole;
  readonly settings: HouseholdSettings;
  readonly locale: 'uk' | 'en';
  /** ISO-момент soft delete або null для активного household. */
  readonly deletedAt: string | null;
  readonly isCurrent: boolean;
}

export interface Member {
  readonly userId: string;
  readonly displayName: string;
  readonly role: HouseholdRole;
}

export interface Account {
  readonly id: string;
  readonly householdId: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: CurrencyCode;
  readonly openingBalance: Money;
  readonly isActive: boolean;
  readonly sortOrder: number;
  readonly archived: boolean;
}

export interface AccountWithBalance extends Account {
  readonly balance: Money;
}

export interface Category {
  readonly id: string;
  readonly householdId: string;
  readonly parentId: string | null;
  readonly kind: CategoryKind;
  readonly name: string;
  readonly icon: string | null;
  readonly isSystem: boolean;
  readonly sortOrder: number;
  readonly archived: boolean;
}

export interface Transaction {
  readonly id: string;
  readonly householdId: string;
  readonly accountId: string;
  readonly type: TransactionType;
  readonly amount: Money;
  /** Сума в базовій валюті household (знімок на дату транзакції). */
  readonly baseAmount: Money;
  readonly fxRate: string | null;
  readonly occurredAt: string;
  readonly localDate: LocalDate;
  readonly categoryId: string | null;
  readonly merchant: string | null;
  readonly note: string | null;
  readonly isShared: boolean;
  readonly userId: string;
  readonly source: TransactionSource;
  readonly deletedAt: string | null;
}

/** Рядок агрегату з БД (`period_summary`): сума в мінімальних одиницях базової валюти. */
export interface PeriodTotalRow {
  readonly type: TransactionType;
  readonly categoryId: string | null;
  readonly totalMinor: bigint;
  readonly count: number;
}
