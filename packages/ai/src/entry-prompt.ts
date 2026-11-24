import type { Account, Category, CurrencyCode, LocalDate } from '@crab/core';

/** Версія промпту йде в llm_calls.prompt_version; змінив промпт — підніми версію і прожени eval. */
export const ENTRY_PROMPT_VERSION = 'entry-v1';

export const ENTRY_SCHEMA_NAME = 'crab_entry';

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({
  type: [type, 'null'],
  ...extra,
});

/** JSON Schema відповіді (OpenAI structured output, strict: усі поля обовʼязкові, null — «не знаю»). */
export const ENTRY_SCHEMA: Readonly<Record<string, unknown>> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'kind',
    'amount',
    'currency',
    'date',
    'category_id',
    'account_id',
    'from_account_id',
    'to_account_id',
    'merchant',
    'note',
    'confidence',
  ],
  properties: {
    kind: { type: 'string', enum: ['expense', 'income', 'transfer', 'unknown'] },
    amount: nullable('string', {
      description: 'Decimal, dot separator, no grouping: "1250", "65.5"',
    }),
    currency: { type: ['string', 'null'], enum: ['UAH', 'USD', 'EUR', null] },
    date: nullable('string', { description: 'YYYY-MM-DD or null when not mentioned' }),
    category_id: nullable('string'),
    account_id: nullable('string'),
    from_account_id: nullable('string'),
    to_account_id: nullable('string'),
    merchant: nullable('string'),
    note: nullable('string'),
    confidence: { type: 'number', minimum: 0, maximum: 1 },
  },
};

export const ENTRY_SYSTEM_PROMPT = `You convert one short Ukrainian (sometimes Russian or English) message from a personal finance Telegram bot into JSON.
The message describes ONE expense, income, or transfer between the user's own accounts.

Rules:
- Never invent numbers. "amount" must come from the message. "1к"/"1k"/"1 тис" = 1000, "1.5к" = 1500, "1 250" = 1250, "65,50" = 65.5. Output a plain decimal with a dot, no thousands separators. If there is no amount, use null and kind "unknown".
- kind: "transfer" when money moves between two of the user's accounts (переказ, перекинув, переклав, зняв готівку, поповнив накопичувальний, "моно → готівка"). "income" for salary, freelance, cashback, gifts received, "отримав", "+5000". Otherwise "expense".
- currency: only if the message says it (грн, ₴, $, дол, бакс, usd, €, євро). Otherwise null.
- date: only if the message mentions a day (сьогодні, вчора, позавчора, "21.11", weekday). Resolve relative to "today". Otherwise null.
- category_id: the most specific matching category id from the list (prefer a subcategory). Must match kind. null if unsure. Never for transfers.
- account_id: only if the message names an account, bank, or payment method ("карткою", "готівкою", "з моно"). For transfers use from_account_id and to_account_id instead (for "зняв готівку" from = card, to = cash). Ids only from the list, else null.
- merchant: shop/brand/service name if present (Сільпо, АТБ, Uklon, Bolt, Netflix), else null.
- note: a short description in the user's words without the amount, currency, date, or account. null if nothing is left.
- confidence: 0..1, how sure you are about kind, amount, and category together.`;

export interface PromptAliases {
  readonly accounts: ReadonlyMap<string, string>; // alias → id
  readonly categories: ReadonlyMap<string, string>;
}

/**
 * Користувацьке повідомлення для моделі. Id рахунків і категорій замінені короткими аліасами
 * (a1, c1…) — менше токенів і модель не може «вгадати» чужий uuid.
 */
export function buildEntryPrompt(input: {
  readonly text: string;
  readonly today: LocalDate;
  readonly baseCurrency: CurrencyCode;
  readonly accounts: readonly Account[];
  readonly categories: readonly Category[];
}): { user: string; aliases: PromptAliases } {
  const accounts = new Map<string, string>();
  const categories = new Map<string, string>();
  const accLines = input.accounts
    .filter((a) => !a.archived && a.isActive)
    .map((a, i) => {
      const alias = `a${String(i + 1)}`;
      accounts.set(alias, a.id);
      return `${alias} | ${a.name} | ${a.type} | ${a.currency}`;
    });
  const active = input.categories.filter((c) => !c.archived);
  const byId = new Map(active.map((c) => [c.id, c]));
  let n = 0;
  const catLines = (kind: 'expense' | 'income') =>
    active
      .filter((c) => c.kind === kind)
      .map((c) => {
        const alias = `c${String(++n)}`;
        categories.set(alias, c.id);
        const parent = c.parentId ? byId.get(c.parentId) : undefined;
        return `${alias} | ${parent ? `${parent.name} / ` : ''}${c.name}`;
      });
  const expense = catLines('expense');
  const income = catLines('income');
  const user = [
    `today: ${input.today}`,
    `base currency: ${input.baseCurrency}`,
    'accounts (id | name | type | currency):',
    ...accLines,
    'expense categories (id | name):',
    ...expense,
    'income categories (id | name):',
    ...income,
    '',
    `message: ${JSON.stringify(input.text)}`,
  ].join('\n');
  return { user, aliases: { accounts, categories } };
}
