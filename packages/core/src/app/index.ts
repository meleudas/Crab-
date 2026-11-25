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

export * from './errors.js';
export * from './model.js';
export type * from './ports.js';
export * from './summary.js';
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
