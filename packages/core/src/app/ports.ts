import type { CurrencyCode } from '../money/currency.js';
import type { LocalDate } from '../time/local-date.js';
import type {
  Account,
  Budget,
  BudgetStatusRow,
  FxRateSource,
  Transfer,
  AccountType,
  Category,
  CategoryKind,
  Household,
  Member,
  PeriodTotalRow,
  Transaction,
  TransactionSource,
  TransactionType,
} from './model.js';

/**
 * Порт до сховища (Supabase у web/боті, in-memory у тестах). Реалізація відповідає лише за I/O
 * і мапінг помилок у доменні (NotFoundError, ForbiddenError, FxRateMissingError, …);
 * уся валідація — у сервісах.
 */
export interface FinanceRepository {
  // households
  listHouseholds(): Promise<Household[]>;
  createHousehold(input: NewHouseholdRecord): Promise<string>;
  updateHousehold(id: string, patch: HouseholdPatchRecord): Promise<void>;
  setCurrentHousehold(id: string): Promise<void>;
  deleteHousehold(id: string): Promise<void>;
  restoreHousehold(id: string): Promise<void>;
  createInvite(householdId: string): Promise<{ token: string; expiresAt: string }>;
  acceptInvite(token: string, displayName: string): Promise<string>;
  listMembers(householdId: string): Promise<Member[]>;

  // accounts
  listAccounts(householdId: string): Promise<Account[]>;
  /** Баланси рахунків (БД) і їх оцінка в базовій валюті на дату (за замовчуванням — сьогодні). */
  accountValuations(householdId: string, on?: LocalDate): Promise<AccountValuationRecord[]>;
  createAccount(input: NewAccountRecord): Promise<Account>;
  updateAccount(id: string, patch: AccountPatchRecord): Promise<Account>;

  // categories
  listCategories(householdId: string): Promise<Category[]>;
  createCategory(input: NewCategoryRecord): Promise<Category>;
  updateCategory(id: string, patch: CategoryPatchRecord): Promise<Category>;

  // transactions
  getTransaction(id: string): Promise<Transaction | null>;
  listTransactions(filter: TransactionFilter): Promise<Transaction[]>;
  createTransaction(input: NewTransactionRecord): Promise<Transaction>;
  updateTransaction(id: string, patch: TransactionPatchRecord): Promise<Transaction>;
  deleteTransaction(id: string): Promise<Transaction>;
  undoTransaction(id: string): Promise<Transaction>;
  undoLastAction(householdId: string): Promise<Transaction>;
  periodTotals(filter: PeriodTotalsFilter): Promise<PeriodTotalRow[]>;

  // transfers
  getTransfer(id: string): Promise<Transfer | null>;
  listTransfers(filter: TransferFilter): Promise<Transfer[]>;
  createTransfer(input: NewTransferRecord): Promise<Transfer>;
  updateTransfer(id: string, patch: TransferPatchRecord): Promise<Transfer>;
  deleteTransfer(id: string): Promise<Transfer>;
  undoTransfer(id: string): Promise<Transfer>;

  // budgets
  listBudgets(householdId: string): Promise<Budget[]>;
  createBudget(input: NewBudgetRecord): Promise<Budget>;
  updateBudget(id: string, patch: BudgetPatchRecord): Promise<Budget>;
  budgetStatus(filter: PeriodTotalsFilter): Promise<BudgetStatusRow[]>;
}

export interface AccountValuationRecord {
  accountId: string;
  balanceMinor: bigint;
  /** null — немає курсу. Для базової валюти = balanceMinor. */
  baseBalanceMinor: bigint | null;
  fxRate: string | null;
  fxRateSource: FxRateSource | null;
  fxRateDate: LocalDate | null;
}

export interface TransferFilter {
  householdId: string;
  from: LocalDate;
  to: LocalDate;
  /** Переказ з або на цей рахунок. */
  accountId?: string;
}

export interface NewTransferRecord {
  householdId: string;
  fromAccountId: string;
  toAccountId: string;
  fromAmountMinor: bigint;
  /** Сума зарахування (між валютами) — тоді курс рахує БД з двох сум. */
  toAmountMinor: bigint | null;
  /** Ручний курс «to за 1 from». null і без toAmount → курс НБУ/ручний на дату. */
  fxRate: string | null;
  occurredAt: string;
  localDate: LocalDate;
  note: string | null;
  source: TransactionSource;
  rawInput: string | null;
  idempotencyKey: string | null;
}

export interface TransferPatchRecord {
  fromAccountId?: string;
  toAccountId?: string;
  fromAmountMinor?: bigint;
  toAmountMinor?: bigint;
  fxRate?: string;
  occurredAt?: string;
  localDate?: LocalDate;
  note?: string | null;
}

export interface NewBudgetRecord {
  householdId: string;
  categoryId: string | null;
  amountMinor: bigint;
  warnPct: number;
}

export interface BudgetPatchRecord {
  amountMinor?: bigint;
  warnPct?: number;
  archived?: boolean;
}

export interface NewHouseholdRecord {
  name: string;
  displayName: string;
  baseCurrency: CurrencyCode;
  timeZone: string;
  locale: 'uk' | 'en';
  monthStartDay: number;
}

export interface HouseholdPatchRecord {
  name?: string;
  timeZone?: string;
  locale?: 'uk' | 'en';
  monthStartDay?: number;
}

export interface NewAccountRecord {
  householdId: string;
  name: string;
  type: AccountType;
  currency: CurrencyCode;
  openingBalanceMinor: bigint;
  sortOrder: number;
}

export interface AccountPatchRecord {
  name?: string;
  type?: AccountType;
  openingBalanceMinor?: bigint;
  isActive?: boolean;
  sortOrder?: number;
  archived?: boolean;
}

export interface NewCategoryRecord {
  householdId: string;
  parentId: string | null;
  kind: CategoryKind;
  name: string;
  icon: string | null;
}

export interface CategoryPatchRecord {
  name?: string;
  icon?: string | null;
  archived?: boolean;
}

export interface NewTransactionRecord {
  householdId: string;
  accountId: string;
  type: TransactionType;
  amountMinor: bigint;
  occurredAt: string;
  localDate: LocalDate;
  categoryId: string | null;
  merchant: string | null;
  note: string | null;
  isShared: boolean;
  source: TransactionSource;
  rawInput: string | null;
  idempotencyKey: string | null;
  /** Явний курс (override). null → БД підставить ручний курс household або НБУ. */
  fxRate: string | null;
}

export interface TransactionPatchRecord {
  accountId?: string;
  type?: TransactionType;
  amountMinor?: bigint;
  occurredAt?: string;
  localDate?: LocalDate;
  categoryId?: string | null;
  merchant?: string | null;
  note?: string | null;
  isShared?: boolean;
  fxRate?: string;
}

export interface TransactionFilter {
  householdId: string;
  /** Включно. */
  from: LocalDate;
  /** НЕ включно. */
  to: LocalDate;
  accountId?: string;
  /** Категорія або її підкатегорії (сервіс розгортає дерево). */
  categoryIds?: readonly string[];
  isShared?: boolean;
  type?: TransactionType;
  limit?: number;
}

export interface PeriodTotalsFilter {
  householdId: string;
  from: LocalDate;
  to: LocalDate;
  accountId?: string;
  isShared?: boolean;
}
