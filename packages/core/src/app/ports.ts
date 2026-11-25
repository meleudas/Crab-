import type { RateBucket, RateLimitResult } from './rate-limits.js';
import type {
  DestructiveAction,
  DestructiveChallenge,
  DestructiveExecuteResult,
  DestructivePreview,
} from './destructive.js';
import type {
  AdvisorAction,
  AdvisorActionStatus,
  AdvisorMessage,
  NewAdvisorAction,
  NewAdvisorMessage,
} from './advisor.js';
import type { CurrencyCode } from '../money/currency.js';
import type { LocalDate } from '../time/local-date.js';
import type {
  Account,
  Budget,
  BudgetStatusRow,
  MemberSettings,
  CategoryRule,
  TelegramLink,
  FxRateSource,
  AiUsageToday,
  Receipt,
  ReceiptItemCategorySource,
  ReceiptReviewField,
  SimilarReceipt,
  Transfer,
  AccountType,
  Category,
  CategoryKind,
  Household,
  Member,
  PeriodTotalRow,
  GoalContributionRow,
  GoalRow,
  OccurrenceStatus,
  RecurringCommitmentRow,
  RecurringFrequency,
  RecurringOccurrence,
  RecurringPayment,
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
  /** Мої роль, ім'я і рахунок бота в household. */
  memberSettings(householdId: string): Promise<MemberSettings>;
  /** Змінити моє імʼя в household (як мене бачать інші учасники). */
  setMyDisplayName(householdId: string, displayName: string): Promise<void>;
  setDefaultAccount(householdId: string, accountId: string | null): Promise<void>;
  /** Увімкнути/вимкнути мої алерти бюджетів у Telegram. */
  setBudgetNotifications(householdId: string, enabled: boolean): Promise<void>;

  // telegram (прив'язка робиться з web, використовує бот)
  createTelegramLinkToken(householdId: string): Promise<{ token: string; expiresAt: string }>;
  /** Моя активна прив'язка Telegram або null. */
  getTelegramLink(): Promise<TelegramLink | null>;
  revokeTelegramLink(id: string): Promise<void>;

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
  /** Мої правила «слово → категорія» (бачу лише свої). */
  listCategoryRules(householdId: string): Promise<CategoryRule[]>;
  /** Створити або переписати правило для pattern. */
  learnCategoryRule(
    householdId: string,
    pattern: string,
    categoryId: string,
  ): Promise<CategoryRule>;
  deleteCategoryRule(id: string): Promise<void>;
  /** Правило спрацювало (hits + 1). */
  touchCategoryRule(id: string): Promise<void>;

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
  /** /undo бота: моя остання дія з транзакцією або переказом (вікно 15 хв). */
  undoLastEntry(
    householdId: string,
  ): Promise<{ entityType: 'transaction' | 'transfer' | 'receipt'; entityId: string }>;

  // receipts (фаза 6)
  /** Новий чек (processing) зі шляхом для фото `<household>/<receipt>.<ext>`. */
  createReceipt(input: NewReceiptRecord): Promise<Receipt>;
  /** Завантажити фото у приватний бакет (шлях — з createReceipt). */
  uploadReceiptImage(path: string, data: Uint8Array, mimeType: string): Promise<void>;
  /** Тимчасове посилання на фото (секунди). */
  receiptImageUrl(path: string, expiresInSec: number): Promise<string>;
  removeReceiptImage(path: string): Promise<void>;
  /** Результат розпізнавання (позиції замінюються). */
  setReceiptParse(receiptId: string, parse: ReceiptParseRecord): Promise<Receipt>;
  getReceipt(id: string): Promise<Receipt | null>;
  listReceipts(householdId: string, limit: number): Promise<Receipt[]>;
  findSimilarReceipts(receiptId: string): Promise<SimilarReceipt[]>;
  /** Зберегти чек: транзакція на кожну категорію позицій. Повертає створені транзакції. */
  confirmReceipt(input: ConfirmReceiptRecord): Promise<Transaction[]>;
  /** Скасувати чек (збережений — разом із транзакціями). Повертає шлях фото. */
  discardReceipt(id: string): Promise<string | null>;
  transactionsOfReceipt(receiptId: string): Promise<Transaction[]>;

  // Порадник (фаза 9): лише власні повідомлення й дії користувача (RLS)
  listAdvisorMessages(householdId: string, limit: number): Promise<AdvisorMessage[]>;
  addAdvisorMessage(input: NewAdvisorMessage): Promise<AdvisorMessage>;
  clearAdvisorMessages(householdId: string): Promise<void>;
  createAdvisorAction(input: NewAdvisorAction): Promise<AdvisorAction>;
  getAdvisorAction(householdId: string, actionId: string): Promise<AdvisorAction | null>;
  listAdvisorActions(householdId: string, status?: AdvisorActionStatus): Promise<AdvisorAction[]>;
  /**
   * Атомарний перехід статусу дії: лише якщо зараз `from` (інакше null) — захист від подвійного
   * підтвердження (дві кнопки, два пристрої).
   */
  transitionAdvisorAction(
    householdId: string,
    actionId: string,
    from: AdvisorActionStatus,
    to: AdvisorActionStatus,
    resultId: string | null,
  ): Promise<AdvisorAction | null>;

  // AI (фаза 6): денний ліміт витрат household
  aiUsageToday(householdId: string): Promise<AiUsageToday>;
  setAiDailyLimit(householdId: string, limitUsd: number): Promise<void>;
  /** Фаза 10: врахувати подію в ліміті частоти household (фіксоване вікно, атомарно в БД). */
  consumeRateLimit(householdId: string, bucket: RateBucket): Promise<RateLimitResult>;

  // budgets
  listBudgets(householdId: string): Promise<Budget[]>;
  /** Задати ліміт місяця (створює бюджет, якщо активного ще немає). */
  setBudgetLimit(input: BudgetLimitRecord): Promise<{ budgetId: string; warnPct: number }>;
  /** Ліміти всіх активних бюджетів household (історія по місяцях). */
  listBudgetLimits(householdId: string): Promise<BudgetLimitRow[]>;
  archiveBudget(id: string): Promise<void>;
  budgetStatus(filter: PeriodTotalsFilter): Promise<BudgetStatusRow[]>;

  // фаза 7: сповіщення
  setNotificationPrefs(householdId: string, prefs: NotificationPrefsRecord): Promise<void>;

  // фаза 8: аналітика (агрегати рахує БД), net worth у часі
  analyticsTotals(filter: AnalyticsTotalsFilter): Promise<AnalyticsTotalRow[]>;
  analyticsMerchants(filter: AnalyticsFilter & { limit?: number }): Promise<MerchantTotalRow[]>;
  netWorthSeries(query: {
    householdId: string;
    dates: readonly LocalDate[];
    currency?: CurrencyCode;
  }): Promise<NetWorthPointRow[]>;
  /** Валюти, у яких можна показати графіки (базова, валюти рахунків, свіжі курси НБУ). */
  analyticsCurrencies(householdId: string): Promise<CurrencyCode[]>;

  // фаза 7: цілі
  listGoals(householdId: string): Promise<GoalRow[]>;
  createGoal(input: NewGoalRecord): Promise<GoalRow>;
  updateGoal(id: string, patch: GoalPatchRecord): Promise<GoalRow>;
  deleteGoal(id: string): Promise<void>;
  listGoalContributions(goalId: string): Promise<GoalContributionRow[]>;
  addGoalContribution(input: NewGoalContributionRecord): Promise<GoalContributionRow>;
  deleteGoalContribution(id: string): Promise<void>;

  // фаза 7: регулярні платежі
  listRecurringPayments(householdId: string): Promise<RecurringPayment[]>;
  createRecurringPayment(input: NewRecurringPaymentRecord): Promise<RecurringPayment>;
  updateRecurringPayment(id: string, patch: RecurringPaymentPatchRecord): Promise<RecurringPayment>;
  deleteRecurringPayment(id: string): Promise<void>;
  listRecurringOccurrences(filter: OccurrenceFilter): Promise<RecurringOccurrence[]>;
  /** «Записати»: транзакція з очікуваною (або виправленою) сумою; ідемпотентно. */
  recordRecurringOccurrence(input: RecordOccurrenceRecord): Promise<Transaction>;
  skipRecurringOccurrence(id: string): Promise<void>;
  /** Резерв бюджету: незакриті випадки + майбутні дати в [from, to). */
  recurringCommitments(filter: PeriodTotalsFilter): Promise<RecurringCommitmentRow[]>;

  // підтвердження важливих видалень через пошту
  getDestructiveChallenge(confirmationId: string): Promise<{
    expiresAt: string;
    preview: DestructivePreview;
  }>;
  previewDestructive(input: {
    action: DestructiveAction;
    householdId: string;
    targets: readonly string[];
  }): Promise<DestructivePreview>;
  requestDestructive(input: {
    action: DestructiveAction;
    householdId: string;
    targets: readonly string[];
  }): Promise<DestructiveChallenge>;
  executeDestructive(
    confirmationId: string,
    creds: { code?: string; linkToken?: string },
  ): Promise<DestructiveExecuteResult>;
  executeDestructiveDirect(input: {
    action: DestructiveAction;
    householdId: string;
    targets: readonly string[];
    confirmText?: string;
  }): Promise<DestructiveExecuteResult>;
}

/** null/undefined — не змінювати. */
export interface NotificationPrefsRecord {
  budget?: boolean;
  recurring?: boolean;
  digest?: boolean;
}

export interface NewGoalRecord {
  householdId: string;
  name: string;
  targetMinor: bigint;
  deadline: LocalDate | null;
  accountId: string | null;
  priority: number;
  isShared: boolean;
}

export interface GoalPatchRecord {
  name?: string;
  targetMinor?: bigint;
  deadline?: LocalDate | null;
  accountId?: string | null;
  priority?: number;
  isShared?: boolean;
  archived?: boolean;
}

export interface NewGoalContributionRecord {
  householdId: string;
  goalId: string;
  amountMinor: bigint;
  localDate: LocalDate;
  note: string | null;
}

export interface NewRecurringPaymentRecord {
  householdId: string;
  name: string;
  type: TransactionType;
  amountMinor: bigint;
  accountId: string;
  categoryId: string | null;
  merchant: string | null;
  frequency: RecurringFrequency;
  intervalCount: number;
  anchorDate: LocalDate;
  remind: boolean;
  isShared: boolean;
}

export interface RecurringPaymentPatchRecord {
  name?: string;
  type?: TransactionType;
  amountMinor?: bigint;
  accountId?: string;
  categoryId?: string | null;
  merchant?: string | null;
  frequency?: RecurringFrequency;
  intervalCount?: number;
  anchorDate?: LocalDate;
  remind?: boolean;
  isShared?: boolean;
  active?: boolean;
}

export interface OccurrenceFilter {
  householdId: string;
  status?: OccurrenceStatus;
  paymentId?: string;
  limit?: number;
}

export interface RecordOccurrenceRecord {
  occurrenceId: string;
  amountMinor?: bigint;
  localDate?: LocalDate;
  accountId?: string;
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

export interface BudgetLimitRecord {
  householdId: string;
  categoryId: string | null;
  /** Перший день місяця-мітки. */
  month: LocalDate;
  amountMinor: bigint;
  /** null — не змінювати (для нового бюджету — 80). */
  warnPct: number | null;
}

export interface BudgetLimitRow {
  budgetId: string;
  month: LocalDate;
  amountMinor: bigint;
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
  /** Автор запису (фільтр «учасник», фаза 8). */
  userId?: string;
  limit?: number;
}

/** Фільтри аналітики (SPEC M9): період [from, to), валюта показу, рахунок, категорії, учасник, видимість. */
export interface AnalyticsFilter {
  householdId: string;
  from: LocalDate;
  to: LocalDate;
  /** Валюта показу; за замовчуванням базова. Інші — за курсом НБУ на дату кожної транзакції. */
  currency?: CurrencyCode;
  accountId?: string;
  /** Категорія з підкатегоріями (сервіс розгортає дерево). */
  categoryIds?: readonly string[];
  userId?: string;
  isShared?: boolean;
}

export type AnalyticsBucket = 'day' | 'month' | 'period';

export interface AnalyticsTotalsFilter extends AnalyticsFilter {
  bucket: AnalyticsBucket;
}

/** Рядок `analytics_totals`: сума в мінімальних одиницях валюти показу. */
export interface AnalyticsTotalRow {
  /** День / перший день бюджетного місяця-ключа / початок періоду. */
  readonly bucket: LocalDate;
  readonly type: TransactionType;
  readonly categoryId: string | null;
  readonly totalMinor: bigint;
  readonly count: number;
  /** Транзакцій без курсу до валюти показу (у суму не входять). */
  readonly missing: number;
}

export interface MerchantTotalRow {
  readonly merchant: string;
  readonly totalMinor: bigint;
  readonly count: number;
  readonly missing: number;
}

export interface NetWorthPointRow {
  readonly onDate: LocalDate;
  readonly accountId: string;
  readonly currency: CurrencyCode;
  readonly balanceMinor: bigint;
  /** У валюті показу; null — немає курсу. */
  readonly valueMinor: bigint | null;
}

export interface PeriodTotalsFilter {
  householdId: string;
  from: LocalDate;
  to: LocalDate;
  accountId?: string;
  isShared?: boolean;
}

export interface NewReceiptRecord {
  householdId: string;
  imageHash: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  isShared: boolean;
  source: 'telegram' | 'web';
}

export interface ReceiptItemRecord {
  name: string;
  quantity: string | null;
  amountMinor: bigint;
  categoryId: string | null;
  categorySource: ReceiptItemCategorySource | null;
  needsReview: boolean;
}

export interface ReceiptParseRecord {
  status: 'parsed' | 'failed';
  merchant: string | null;
  totalMinor: bigint | null;
  currency: CurrencyCode | null;
  purchasedOn: LocalDate | null;
  fiscalNumber: string | null;
  confidence: number | null;
  review: readonly ReceiptReviewField[];
  /** Сирий результат моделі для відладки (без фото). */
  ocrPayload: unknown;
  items: readonly ReceiptItemRecord[];
}

export interface ConfirmReceiptRecord {
  receiptId: string;
  accountId: string;
  /** Категорії позицій після правок користувача. */
  items: readonly { id: string; categoryId: string | null }[];
  totalMinor: bigint | null;
  purchasedOn: LocalDate | null;
  merchant: string | null;
}
