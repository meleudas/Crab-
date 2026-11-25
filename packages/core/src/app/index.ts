import type { InstantInput } from '../time/instant.js';
import { now } from '../time/instant.js';
import { createAccountService } from './accounts.js';
import { createCategoryService } from './categories.js';
import { createHouseholdService } from './households.js';
import type { FinanceRepository } from './ports.js';
import { createTransactionService } from './transactions.js';
import { createTransferService } from './transfers.js';
import { createBudgetService } from './budgets.js';
import { createTelegramService } from './telegram.js';
import { createReceiptService } from './receipts.js';
import { createGoalService } from './goals.js';
import { createRecurringService } from './recurring.js';
import { createDigestService } from './digest.js';
import { createAdvisorService } from './advisor.js';
import { createDestructiveService } from './destructive.js';
import { createAnalyticsService } from './analytics.js';
import { createExportService } from './export.js';

export * from './errors.js';
export * from './destructive.js';
export * from './model.js';
export type * from './ports.js';
export * from './summary.js';
export * from './analytics.js';
export * from './advisor.js';
export * from './export.js';
export * from './rate-limits.js';
export {
  buildCategoryTree,
  categoryWithDescendants,
  type CategoryNode,
  type CategoryService,
} from './categories.js';
export type { AccountService, NetWorth } from './accounts.js';
export type { TransferInput, TransferService, TransferUpdate } from './transfers.js';
export {
  DEFAULT_WARN_PCT,
  monthStartOf,
  type BudgetLine,
  type BudgetOverview,
  type BudgetService,
} from './budgets.js';
export type { PeriodQuery } from './shared.js';
export type { HouseholdService } from './households.js';
export type { TelegramService } from './telegram.js';
export type {
  TransactionInput,
  TransactionListQuery,
  TransactionService,
  TransactionUpdate,
} from './transactions.js';
export {
  createAccountService,
  createBudgetService,
  createCategoryService,
  createHouseholdService,
  createTransactionService,
  createTelegramService,
  createTransferService,
};

/** Усі прикладні сервіси поверх одного репозиторію (web і бот створюють їх однаково). */
export function createFinanceServices(repo: FinanceRepository, clock: () => InstantInput = now) {
  return {
    households: createHouseholdService(repo),
    accounts: createAccountService(repo),
    categories: createCategoryService(repo),
    transactions: createTransactionService(repo, clock),
    transfers: createTransferService(repo, clock),
    budgets: createBudgetService(repo, clock),
    telegram: createTelegramService(repo),
    receipts: createReceiptService(repo),
    goals: createGoalService(repo, clock),
    recurring: createRecurringService(repo, clock),
    digest: createDigestService(repo, clock),
    analytics: createAnalyticsService(repo, clock),
    exports: createExportService(repo, clock),
    advisor: createAdvisorService(repo, clock),
    destructive: createDestructiveService(repo),
  };
}

export type FinanceServices = ReturnType<typeof createFinanceServices>;
export { createMemoryRepository } from './memory-repository.js';
export {
  MAX_RECEIPT_IMAGE_BYTES,
  RECEIPT_MIME_TYPES,
  type ReceiptGroup,
  type ReceiptMimeType,
  type ReceiptService,
  createReceiptService,
  itemAmounts,
  receiptGroups,
  receiptMismatch,
  receiptSumOk,
  receiptTolerance,
  sha256Hex,
} from './receipts.js';
export {
  SAVINGS_MONTHS,
  createGoalService,
  savingsRate,
  toGoal,
  type Goal,
  type GoalContribution,
  type GoalInput,
  type GoalService,
  type GoalUpdate,
  type GoalView,
  type GoalsOverview,
  type SavingsMonth,
  type SavingsRate,
} from './goals.js';
export {
  forecastGoals,
  goalOrder,
  monthsUntil,
  type GoalForecast,
  type GoalStatus,
} from './goal-forecast.js';
export {
  PRICE_LOOKBACK_DAYS,
  RECURRING_FREQUENCIES,
  createRecurringService,
  type PendingOccurrence,
  type RecurringInput,
  type RecurringService,
  type RecurringUpdate,
  type UpcomingPayment,
} from './recurring.js';
export { detectPriceChanges, merchantKey, type PriceChange } from './price-changes.js';
export { firstSeqOnOrAfter, recurringDate, recurringDatesBetween } from './schedule.js';
export {
  createDigestService,
  digestInsight,
  weekStartOf,
  type DigestInsight,
  type DigestService,
  type MonthlyDigest,
  type WeeklyDigest,
} from './digest.js';
export {
  LIVE_TABLES,
  createMemoryLiveUpdates,
  type LiveStatus,
  type LiveSubscription,
  type LiveTable,
  type LiveUpdates,
  type MemoryLiveUpdates,
} from './live.js';
