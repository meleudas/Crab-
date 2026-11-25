import { type CurrencyCode, isCurrencyCode } from '../money/currency.js';
import { type Money, money } from '../money/money.js';
import { MoneyParseError, parseMoney } from '../money/parse.js';
import { ValidationError } from './errors.js';
import type { DestructiveCredentials } from './destructive.js';
import type { LocalDate } from '../time/local-date.js';
import { ACCOUNT_TYPES, type Account, type AccountType, type AccountValuation } from './model.js';
import { loadHousehold } from './shared.js';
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

export interface NetWorth {
  /** Сума в базовій валюті household. */
  readonly total: Money;
  readonly accounts: readonly AccountValuation[];
  /** Id рахунків без курсу (не увійшли в total). */
  readonly unvalued: readonly string[];
}

export function createAccountService(repo: FinanceRepository) {
  /**
   * Рахунки з балансами (рахує БД: початковий + транзакції ± перекази) і їх оцінкою
   * в базовій валюті household за курсом НБУ на дату (за замовчуванням — сьогодні).
   */
  async function listWithBalances(
    householdId: string,
    options: { includeArchived?: boolean; on?: LocalDate } = {},
  ): Promise<AccountValuation[]> {
    const [household, accounts, valuations] = await Promise.all([
      loadHousehold(repo, householdId),
      repo.listAccounts(householdId),
      repo.accountValuations(householdId, options.on),
    ]);
    const base = household.settings.baseCurrency;
    const byId = new Map(valuations.map((v) => [v.accountId, v]));
    return accounts
      .filter((a) => (options.includeArchived ?? false) || !a.archived)
      .map((a): AccountValuation => {
        const v = byId.get(a.id);
        const balance = money(v?.balanceMinor ?? a.openingBalance.amount, a.currency);
        const baseMinor = a.currency === base ? balance.amount : (v?.baseBalanceMinor ?? null);
        return {
          ...a,
          balance,
          baseBalance: baseMinor === null ? null : money(baseMinor, base),
          valuationRate:
            v?.fxRate && v.fxRateSource && v.fxRateDate
              ? { rate: v.fxRate, source: v.fxRateSource, date: v.fxRateDate }
              : null,
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'uk'));
  }

  return {
    list: (householdId: string) => repo.listAccounts(householdId),

    listWithBalances,

    /**
     * Загальний баланс (net worth) у базовій валюті: сума оцінок усіх активних рахунків.
     * Рахунки без курсу не враховуються і повертаються в `unvalued`, щоб UI це показав.
     */
    async netWorth(householdId: string, on?: LocalDate): Promise<NetWorth> {
      const household = await loadHousehold(repo, householdId);
      const accounts = await listWithBalances(householdId, on ? { on } : {});
      const base = household.settings.baseCurrency;
      const valued = accounts.filter((a) => a.baseBalance !== null);
      return {
        total: money(
          valued.reduce((acc, a) => acc + (a.baseBalance?.amount ?? 0n), 0n),
          base,
        ),
        accounts,
        unvalued: accounts.filter((a) => a.baseBalance === null).map((a) => a.id),
      };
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

    archive: (account: Account, creds?: DestructiveCredentials) =>
      creds
        ? repo.executeDestructive(creds.id, creds).then(() => undefined)
        : repo.updateAccount(account.id, { archived: true }).then(() => undefined),
    restore: (account: Account) => repo.updateAccount(account.id, { archived: false }),
  };
}

export type AccountService = ReturnType<typeof createAccountService>;
