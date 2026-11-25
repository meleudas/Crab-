import type { HouseholdSettings } from '../household.js';
import type { CurrencyCode } from '../money/currency.js';
import type { Money } from '../money/money.js';
import type { LocalDate } from '../time/local-date.js';

/** Доменні моделі прикладного шару (не рядки БД). Гроші — Money, дати — ISO / LocalDate. */

export type HouseholdRole = 'owner' | 'member';
export type AccountType = 'cash' | 'card' | 'bank' | 'savings' | 'debt';
export type CategoryKind = 'expense' | 'income';
export type TransactionType = 'expense' | 'income';
export type TransactionSource =
  'manual' | 'telegram_text' | 'telegram_voice' | 'receipt' | 'import' | 'recurring';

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
  /** Чек, з якого створено транзакцію (фаза 6), або null. */
  readonly receiptId: string | null;
  readonly deletedAt: string | null;
}

/** Рядок агрегату з БД (`period_summary`): сума в мінімальних одиницях базової валюти. */
export interface PeriodTotalRow {
  readonly type: TransactionType;
  readonly categoryId: string | null;
  readonly totalMinor: bigint;
  readonly count: number;
}

export type FxRateSource = 'nbu' | 'manual';

/** Курс, яким оцінено рахунок у базовій валюті (null-поля — для базової валюти). */
export interface ValuationRate {
  /** Десятковий рядок: скільки базової валюти за 1 одиницю валюти рахунку. */
  readonly rate: string;
  readonly source: FxRateSource;
  readonly date: LocalDate;
}

export interface AccountValuation extends AccountWithBalance {
  /** Баланс у базовій валюті household; null — немає курсу. */
  readonly baseBalance: Money | null;
  readonly valuationRate: ValuationRate | null;
}

export interface Transfer {
  readonly id: string;
  readonly householdId: string;
  readonly fromAccountId: string;
  readonly toAccountId: string;
  readonly fromAmount: Money;
  readonly toAmount: Money;
  /** «to за 1 from»; null — та сама валюта. */
  readonly fxRate: string | null;
  readonly fxRateSource: FxRateSource | null;
  readonly occurredAt: string;
  readonly localDate: LocalDate;
  readonly note: string | null;
  readonly userId: string;
  readonly source: TransactionSource;
  readonly deletedAt: string | null;
}

export type BudgetState = 'ok' | 'warning' | 'exceeded';

export interface Budget {
  readonly id: string;
  readonly householdId: string;
  /** null — загальний бюджет на всі витрати. */
  readonly categoryId: string | null;
  /** Поріг попередження, % (1–100). */
  readonly warnPct: number;
}

/**
 * Ліміт бюджету на бюджетний місяць (фаза 4: історія по місяцях). Місяць без власного
 * запису успадковує ліміт найближчого попереднього. `month` — перший день місяця-мітки.
 */
export interface BudgetLimit {
  readonly budgetId: string;
  readonly month: LocalDate;
  /** У базовій валюті household. */
  readonly limit: Money;
}

/** Рядок `budget_status`: витрачене рахує БД. */
export interface BudgetStatusRow {
  readonly budgetId: string;
  readonly categoryId: string | null;
  readonly limitMinor: bigint;
  /** Місяць, з якого діє ліміт (може бути раніше за запитаний — успадкований). */
  readonly limitMonth: LocalDate;
  readonly warnPct: number;
  readonly spentMinor: bigint;
  readonly remainingMinor: bigint;
  /** Відсоток використання (для показу), напр. 88.7. */
  readonly usedPct: number;
  readonly status: BudgetState;
}

/** Мої налаштування в household (рахунок бота за замовчуванням — фаза 4). */
export interface MemberSettings {
  readonly role: HouseholdRole;
  readonly displayName: string;
  readonly defaultAccountId: string | null;
  /** Надсилати мені в Telegram алерти бюджетів і зміни цін підписок (фази 5, 7). */
  readonly budgetAlerts: boolean;
  /** Нагадування про мої регулярні платежі в день оплати (фаза 7). */
  readonly recurringReminders: boolean;
  /** Щотижневий дайджест у неділю ввечері (фаза 7). */
  readonly weeklyDigest: boolean;
}

/**
 * Особисте правило категоризації (фаза 5): слово або merchant → категорія.
 * Створюється, коли користувач виправляє категорію в картці бота.
 */
export interface CategoryRule {
  readonly id: string;
  readonly householdId: string;
  /** Нормалізоване слово/фраза в нижньому регістрі. */
  readonly pattern: string;
  readonly categoryId: string;
  readonly hits: number;
  readonly updatedAt: string;
}

export interface TelegramLink {
  readonly id: string;
  readonly username: string | null;
  readonly linkedAt: string;
}

/** Що скасував /undo: транзакцію, переказ або весь чек (фаза 6). */
export type UndoneEntry =
  | { readonly kind: 'transaction'; readonly transaction: Transaction }
  | { readonly kind: 'transfer'; readonly transfer: Transfer }
  | {
      readonly kind: 'receipt';
      readonly receipt: Receipt;
      /** Транзакції чека після /undo (deletedAt ≠ null — скасовано, null — відновлено). */
      readonly transactions: readonly Transaction[];
    };

// ---------- Чеки (фаза 6) ----------

export type ReceiptStatus = 'processing' | 'parsed' | 'failed' | 'saved' | 'discarded';
/** Поля чека, що «потребують уточнення». */
export type ReceiptReviewField = 'merchant' | 'date' | 'total' | 'items';
export type ReceiptItemCategorySource = 'rule' | 'ai' | 'keywords' | 'user';

export interface ReceiptItem {
  readonly id: string;
  readonly position: number;
  readonly name: string;
  readonly quantity: string | null;
  /** Сума рядка; знижка — відʼємна. */
  readonly amount: Money;
  readonly categoryId: string | null;
  readonly categorySource: ReceiptItemCategorySource | null;
  readonly needsReview: boolean;
}

export interface Receipt {
  readonly id: string;
  readonly householdId: string;
  readonly userId: string;
  readonly isShared: boolean;
  readonly status: ReceiptStatus;
  /** Шлях у приватному бакеті Storage `receipts`. */
  readonly storagePath: string | null;
  readonly imageHash: string;
  readonly source: 'telegram' | 'web';
  readonly merchant: string | null;
  readonly total: Money | null;
  readonly purchasedOn: LocalDate | null;
  readonly fiscalNumber: string | null;
  readonly confidence: number | null;
  readonly review: readonly ReceiptReviewField[];
  readonly accountId: string | null;
  readonly createdAt: string;
  readonly savedAt: string | null;
  readonly items: readonly ReceiptItem[];
}

/** Схожий збережений чек (попередження про дубль, рішення фази 6: не блокує). */
export interface SimilarReceipt {
  readonly id: string;
  readonly merchant: string | null;
  readonly total: Money | null;
  readonly purchasedOn: LocalDate | null;
  readonly savedAt: string | null;
  /** image — той самий файл; details — той самий merchant + сума + дата. */
  readonly match: 'image' | 'details';
}

/** Витрати household на AI за сьогодні і денний ліміт (USD). */
export interface AiUsageToday {
  readonly spentUsd: number;
  readonly limitUsd: number;
  readonly localDate: LocalDate;
}

// ---------------------------------------------------------------- фаза 7: цілі й регулярні платежі

/** Ціль накопичення (SPEC M7). Суми — у базовій валюті household, мінімальні одиниці. */
export interface GoalRow {
  readonly id: string;
  readonly householdId: string;
  readonly userId: string;
  readonly name: string;
  readonly targetMinor: bigint;
  readonly deadline: LocalDate | null;
  /** Рахунок, де лежать гроші цілі (довідково: внески баланс не змінюють). */
  readonly accountId: string | null;
  /** 1 — найвищий пріоритет. */
  readonly priority: number;
  readonly isShared: boolean;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  /** Сума внесків (зняття — відʼємні внески). */
  readonly savedMinor: bigint;
  readonly contributions: number;
  readonly lastContributionOn: LocalDate | null;
}

/** Явний «внесок» у ціль (рішення фази 7: окрема дія, не з переказів). */
export interface GoalContributionRow {
  readonly id: string;
  readonly householdId: string;
  readonly goalId: string;
  readonly userId: string;
  /** Відʼємний — зняття. */
  readonly amountMinor: bigint;
  readonly localDate: LocalDate;
  readonly note: string | null;
  readonly createdAt: string;
}

export type RecurringFrequency = 'weekly' | 'monthly' | 'yearly';

/** Регулярний платіж (SPEC M8): сума, періодичність, наступна дата. */
export interface RecurringPayment {
  readonly id: string;
  readonly householdId: string;
  readonly userId: string;
  readonly name: string;
  readonly type: TransactionType;
  /** У валюті рахунку. */
  readonly amount: Money;
  readonly accountId: string;
  readonly categoryId: string | null;
  /** За ним вручну записана оплата закриває нагадування і шукаються зміни ціни. */
  readonly merchant: string | null;
  readonly frequency: RecurringFrequency;
  /** Кожні N тижнів/місяців/років. */
  readonly intervalCount: number;
  /** Дата, від якої рахується розклад. */
  readonly anchorDate: LocalDate;
  readonly nextDue: LocalDate;
  readonly remind: boolean;
  readonly isShared: boolean;
  readonly active: boolean;
  readonly createdAt: string;
}

export type OccurrenceStatus = 'pending' | 'recorded' | 'skipped';

/** Настала дата платежу: чекає «Записати» / «Пропустити». */
export interface RecurringOccurrence {
  readonly id: string;
  readonly householdId: string;
  readonly paymentId: string;
  readonly dueDate: LocalDate;
  /** Очікувана сума. */
  readonly amount: Money;
  readonly status: OccurrenceStatus;
  readonly transactionId: string | null;
  readonly resolvedAt: string | null;
}

/** Рядок `recurring_commitments`: незакритий випадок або майбутня дата в періоді. */
export interface RecurringCommitmentRow {
  readonly paymentId: string;
  /** null — дата ще не настала. */
  readonly occurrenceId: string | null;
  readonly dueDate: LocalDate;
  readonly type: TransactionType;
  readonly categoryId: string | null;
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
  /** У базовій валюті; null — немає курсу. */
  readonly baseAmountMinor: bigint | null;
}
