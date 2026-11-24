import { type CurrencyCode, isCurrencyCode } from '../money/currency.js';
import { money } from '../money/money.js';
import { MoneyParseError, parseMoney } from '../money/parse.js';
import { ValidationError } from './errors.js';
import { ACCOUNT_TYPES, type Account, type AccountType, type AccountWithBalance } from './model.js';
import type { AccountPatchRecord, FinanceRepository } from './ports.js';

function normalizeName(name: string): string {
  const v = name.trim().replace(/\s+/g, ' ');
  if (v === '') throw new ValidationError('name', 'required');
  if (v.length > 64) throw new ValidationError('name', 'too_long');
  return v;
}

function parseOpening(value: string | undefined, currency: CurrencyCode): bigint {
  if (value === undefined || value.trim() === '') return 0n;
  try {
    const m = parseMoney(value, { defaultCurrency: currency });
    if (m.currency !== currency) throw new ValidationError('openingBalance', 'currency_mismatch');
    return m.amount;
  } catch (error) {
    if (error instanceof MoneyParseError)
      throw new ValidationError('openingBalance', error.reason.toLowerCase());
    throw error;
  }
}

function assertType(type: string): AccountType {
  if (!(ACCOUNT_TYPES as readonly string[]).includes(type))
    throw new ValidationError('type', 'invalid');
  return type as AccountType;
}

export function createAccountService(repo: FinanceRepository) {
  return {
    list: (householdId: string) => repo.listAccounts(householdId),

    /** Рахунки з балансами (баланс рахує БД: початковий + транзакції ± перекази). */
    async listWithBalances(
      householdId: string,
      options: { includeArchived?: boolean } = {},
    ): Promise<AccountWithBalance[]> {
      const [accounts, balances] = await Promise.all([
        repo.listAccounts(householdId),
        repo.accountBalances(householdId),
      ]);
      const byId = new Map(balances.map((b) => [b.accountId, b.balanceMinor]));
      return accounts
        .filter((a) => (options.includeArchived ?? false) || !a.archived)
        .map((a) => ({
          ...a,
          balance: money(byId.get(a.id) ?? a.openingBalance.amount, a.currency),
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'uk'));
    },

    async create(input: {
      householdId: string;
      name: string;
      type: string;
      currency: string;
      openingBalance?: string;
    }): Promise<Account> {
      const name = normalizeName(input.name);
      const currency = input.currency.toUpperCase();
      if (!isCurrencyCode(currency)) throw new ValidationError('currency', 'invalid');
      const existing = await repo.listAccounts(input.householdId);
      if (
        existing.some(
          (a) => !a.archived && a.name.toLocaleLowerCase('uk') === name.toLocaleLowerCase('uk'),
        )
      ) {
        throw new ValidationError('name', 'duplicate');
      }
      return repo.createAccount({
        householdId: input.householdId,
        name,
        type: assertType(input.type),
        currency,
        openingBalanceMinor: parseOpening(input.openingBalance, currency),
        sortOrder: existing.length === 0 ? 0 : Math.max(...existing.map((a) => a.sortOrder)) + 1,
      });
    },

    async update(
      account: Account,
      input: {
        name?: string;
        type?: string;
        openingBalance?: string;
        isActive?: boolean;
        sortOrder?: number;
      },
    ): Promise<Account> {
      const patch: AccountPatchRecord = {};
      if (input.name !== undefined) patch.name = normalizeName(input.name);
      if (input.type !== undefined) patch.type = assertType(input.type);
      if (input.openingBalance !== undefined)
        patch.openingBalanceMinor = parseOpening(input.openingBalance, account.currency);
      if (input.isActive !== undefined) patch.isActive = input.isActive;
      if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;
      return repo.updateAccount(account.id, patch);
    },

    archive: (account: Account) => repo.updateAccount(account.id, { archived: true }),
    restore: (account: Account) => repo.updateAccount(account.id, { archived: false }),
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
