import type { Money } from '../money/money.js';
import { type InstantInput, now } from '../time/instant.js';
import type { LocalDate } from '../time/local-date.js';
import type { HouseholdMonth } from '../time/period.js';
import { NotFoundError, ValidationError } from './errors.js';
import type { Account, Transfer, TransactionSource } from './model.js';
import type { FinanceRepository, TransferPatchRecord } from './ports.js';
import {
  type PeriodQuery,
  cleanText,
  findActiveAccount,
  loadHousehold,
  parsePositiveAmount,
  resolvePeriod,
  resolveWhen,
  validateRate,
} from './shared.js';

export interface TransferInput {
  householdId: string;
  fromAccountId: string;
  toAccountId: string;
  /** Сума списання у валюті рахунку-джерела. */
  amount: Money | string;
  /**
   * Лише між різними валютами: скільки фактично зараховано (у валюті отримувача).
   * Тоді курс = зараховано / списано. Інакше — `fxRate` або курс НБУ на дату.
   */
  receivedAmount?: Money | string | null;
  /** Лише між різними валютами: ручний курс «отримувач за 1 одиницю джерела». */
  fxRate?: string | null;
  occurredAt?: InstantInput;
  localDate?: LocalDate | string;
  note?: string | null;
  source?: TransactionSource;
  rawInput?: string | null;
  idempotencyKey?: string | null;
}

export type TransferUpdate = Partial<
  Pick<
    TransferInput,
    | 'fromAccountId'
    | 'toAccountId'
    | 'amount'
    | 'receivedAmount'
    | 'fxRate'
    | 'occurredAt'
    | 'localDate'
    | 'note'
  >
>;

const MAX_NOTE = 500;

function blank(value: Money | string | null | undefined): boolean {
  return (
    value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  );
}

/**
 * Перекази між рахунками household. Переказ не є доходом чи витратою: у зведення і бюджети
 * він не потрапляє, а баланси обох рахунків змінює (рахує БД).
 */
export function createTransferService(repo: FinanceRepository, clock: () => InstantInput = now) {
  function pair(accounts: readonly Account[], fromId: string, toId: string) {
    const from = findActiveAccount(accounts, fromId, 'fromAccountId');
    const to = findActiveAccount(accounts, toId, 'toAccountId');
    if (from.id === to.id) throw new ValidationError('toAccountId', 'same_account');
    return { from, to };
  }

  /** Валютна частина: що надіслати в БД (сума зарахування або курс). */
  function pricing(
    from: Account,
    to: Account,
    input: Pick<TransferInput, 'receivedAmount' | 'fxRate'>,
  ): { toAmountMinor: bigint | null; fxRate: string | null } {
    const hasReceived = !blank(input.receivedAmount);
    const hasRate = !blank(input.fxRate);
    if (from.currency === to.currency) {
      // та сама валюта: суми рівні, курс не потрібен — зайві поля ігноруємо
      return { toAmountMinor: null, fxRate: null };
    }
    if (hasReceived && hasRate) throw new ValidationError('fxRate', 'rate_conflict');
    if (hasReceived && input.receivedAmount) {
      return {
        toAmountMinor: parsePositiveAmount(input.receivedAmount, to.currency, 'receivedAmount')
          .amount,
        fxRate: null,
      };
    }
    if (hasRate && input.fxRate) {
      return {
        toAmountMinor: null,
        fxRate: validateRate(input.fxRate, from.currency, to.currency),
      };
    }
    return { toAmountMinor: null, fxRate: null };
  }

  return {
    async create(input: TransferInput): Promise<Transfer> {
      const [household, accounts] = await Promise.all([
        loadHousehold(repo, input.householdId),
        repo.listAccounts(input.householdId),
      ]);
      const { from, to } = pair(accounts, input.fromAccountId, input.toAccountId);
      const amount = parsePositiveAmount(input.amount, from.currency);
      const when = resolveWhen(input, household, clock());
      return repo.createTransfer({
        householdId: household.id,
        fromAccountId: from.id,
        toAccountId: to.id,
        fromAmountMinor: amount.amount,
        ...pricing(from, to, input),
        occurredAt: when.occurredAt,
        localDate: when.localDate,
        note: cleanText(input.note, 'note', MAX_NOTE),
        source: input.source ?? 'manual',
        rawInput: input.rawInput ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      });
    },

    async update(transferId: string, input: TransferUpdate): Promise<Transfer> {
      const current = await repo.getTransfer(transferId);
      if (current?.deletedAt !== null) throw new NotFoundError('Transfer not found');
      const [household, accounts] = await Promise.all([
        loadHousehold(repo, current.householdId),
        repo.listAccounts(current.householdId),
      ]);
      const { from, to } = pair(
        accounts,
        input.fromAccountId ?? current.fromAccountId,
        input.toAccountId ?? current.toAccountId,
      );
      const patch: TransferPatchRecord = {};
      if (from.id !== current.fromAccountId) patch.fromAccountId = from.id;
      if (to.id !== current.toAccountId) patch.toAccountId = to.id;
      if (input.amount !== undefined) {
        patch.fromAmountMinor = parsePositiveAmount(input.amount, from.currency).amount;
      } else if (from.currency !== current.fromAmount.currency) {
        throw new ValidationError('amount', 'currency_mismatch');
      }
      const priced = pricing(from, to, input);
      if (priced.toAmountMinor !== null) patch.toAmountMinor = priced.toAmountMinor;
      if (priced.fxRate !== null) patch.fxRate = priced.fxRate;
      if (input.occurredAt !== undefined || input.localDate !== undefined) {
        const when = resolveWhen(input, household, clock());
        patch.occurredAt = when.occurredAt;
        patch.localDate = when.localDate;
      }
      if (input.note !== undefined) patch.note = cleanText(input.note, 'note', MAX_NOTE);
      return repo.updateTransfer(transferId, patch);
    },

    remove: (transferId: string) => repo.deleteTransfer(transferId),
    undo: (transferId: string) => repo.undoTransfer(transferId),

    async list(query: PeriodQuery & { householdId: string; accountId?: string }): Promise<{
      from: LocalDate;
      to: LocalDate;
      month: HouseholdMonth | null;
      items: Transfer[];
    }> {
      const household = await loadHousehold(repo, query.householdId);
      const period = resolvePeriod(household, query, clock());
      const items = await repo.listTransfers({
        householdId: household.id,
        from: period.from,
        to: period.to,
        ...(query.accountId ? { accountId: query.accountId } : {}),
      });
      return { ...period, items };
    },
  };
}

export type TransferService = ReturnType<typeof createTransferService>;
