import {
  type Account,
  type CategoryRule,
  type CurrencyCode,
  type EntryContext,
  type LocalDate,
  type ParsedAmount,
  type ParsedEntry,
  addDays,
  matchCategoryRule,
  parseAmountText,
  parseEntryText,
} from '@crab/core';
import { amountsFromWords } from './amount-words.js';
import {
  ENTRY_PROMPT_VERSION,
  ENTRY_SCHEMA,
  ENTRY_SCHEMA_NAME,
  ENTRY_SYSTEM_PROMPT,
  type PromptAliases,
  buildEntryPrompt,
} from './entry-prompt.js';
import { type AiCallRecord, type AiProvider, AiProviderError } from './provider.js';
import {
  MAX_ENTRY_TEXT,
  type InjectionLogger,
  reportInjection,
  sanitizeModelText,
} from './security.js';

export interface AiEntryContext extends EntryContext {
  readonly baseCurrency: CurrencyCode;
  /** Мої правила «слово → категорія» (мають пріоритет над AI і словником). */
  readonly rules?: readonly CategoryRule[];
}

export type ReviewField = 'amount' | 'date' | 'category';

export interface AiEntryResult {
  readonly entry: ParsedEntry;
  readonly merchant: string | null;
  /** Впевненість моделі 0..1; null — розібрано правилами без AI. */
  readonly confidence: number | null;
  readonly parser: 'ai' | 'rules';
  /** Чому без AI: немає провайдера, простий запис, помилка провайдера, невалідна відповідь, AI не впевнений. */
  readonly fallback:
    null | 'no_provider' | 'simple' | 'provider_error' | 'invalid_output' | 'ai_unsure';
  readonly categorySource: 'rule' | 'ai' | 'keywords' | null;
  readonly ruleId: string | null;
  /** Поля, які варто перевірити (AI і перевірки розійшлись або сума з тексту словами). */
  readonly review: readonly ReviewField[];
  readonly calls: readonly AiCallRecord[];
}

interface AiOutput {
  kind: 'expense' | 'income' | 'transfer' | 'unknown';
  amount: string | null;
  currency: CurrencyCode | null;
  date: LocalDate | null;
  categoryId: string | null;
  accountId: string | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  merchant: string | null;
  note: string | null;
  confidence: number;
}

const KINDS = new Set(['expense', 'income', 'transfer', 'unknown']);
const CURRENCIES = new Set(['UAH', 'USD', 'EUR']);
const DECIMAL_RE = /^\d{1,12}(?:\.\d{1,2})?$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null;

/** Валідація відповіді моделі за схемою + аліаси → реальні id. */
export function validateAiOutput(
  raw: string,
  aliases: PromptAliases,
  today: LocalDate,
): { ok: true; value: AiOutput } | { ok: false; reason: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json))
    return { ok: false, reason: 'not_object' };
  const o = json as Record<string, unknown>;
  const kind = o.kind;
  if (typeof kind !== 'string' || !KINDS.has(kind)) return { ok: false, reason: 'kind' };
  const amount = o.amount;
  if (amount !== null && (typeof amount !== 'string' || !DECIMAL_RE.test(amount)))
    return { ok: false, reason: 'amount' };
  if (amount !== null && /^0+(?:\.0+)?$/.test(amount)) return { ok: false, reason: 'amount' };
  const currency = o.currency;
  if (currency !== null && (typeof currency !== 'string' || !CURRENCIES.has(currency)))
    return { ok: false, reason: 'currency' };
  const confidence = o.confidence;
  if (typeof confidence !== 'number' || !(confidence >= 0 && confidence <= 1))
    return { ok: false, reason: 'confidence' };
  let date: LocalDate | null = null;
  if (o.date !== null && o.date !== undefined) {
    if (typeof o.date !== 'string' || !ISO_DATE_RE.test(o.date))
      return { ok: false, reason: 'date' };
    const d = o.date as LocalDate;
    // поза розумним вікном — ігноруємо (null), а не валимо весь розбір
    date = d >= addDays(today, -400) && d <= addDays(today, 1) ? d : null;
  }
  const acc = (v: unknown) => (typeof v === 'string' ? (aliases.accounts.get(v) ?? null) : null);
  const cat = (v: unknown) => (typeof v === 'string' ? (aliases.categories.get(v) ?? null) : null);
  return {
    ok: true,
    value: {
      kind: kind as AiOutput['kind'],
      amount,
      currency: currency as CurrencyCode | null,
      date,
      categoryId: cat(o.category_id),
      accountId: acc(o.account_id),
      fromAccountId: acc(o.from_account_id),
      toAccountId: acc(o.to_account_id),
      merchant: sanitizeModelText(str(o.merchant, 80) ?? '', 80) || null,
      note: sanitizeModelText(str(o.note, 500) ?? '', 500) || null,
      confidence,
    },
  };
}

/** «65.50» → «65.5», «1250.00» → «1250» — для порівняння сум. */
function normDecimal(s: string): string {
  const [int = '', frac = ''] = s.split('.');
  const f = frac.replace(/0+$/, '');
  const i = int.replace(/^0+(?=\d)/, '');
  return f ? `${i}.${f}` : i;
}

const NUMBER_RE =
  /(\d+(?:[  ]\d{3})*(?:[.,]\d+)?)\s?(к|k|тис\.?|тисяч[іи]?|тыс\.?|тысяч[иа]?)?(?!\p{L})/giu;

/** Суми, записані цифрами (з урахуванням «1к» і неоднозначних «1,250»). */
export function digitAmountsInText(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(NUMBER_RE)) {
    const num = (m[1] ?? '').replace(/[  ]/g, ' ');
    const parsed = parseAmountText(m[2] ? `${num.replace(/ /g, '')}к` : num);
    if (!parsed) continue;
    if (parsed.kind === 'exact') out.add(normDecimal(parsed.value));
    else for (const o of parsed.options) out.add(normDecimal(o));
  }
  return out;
}

/** Усі суми, які реально є в тексті: цифри й слова («сто», «дві тисячі»). */
export function amountsInText(text: string): Set<string> {
  const out = digitAmountsInText(text);
  for (const w of amountsFromWords(text)) out.add(normDecimal(w));
  return out;
}

const CURRENCY_HINTS: Readonly<Record<string, RegExp>> = {
  USD: /\$|usd|дол|бакс/iu,
  EUR: /€|eur|євро/iu,
  UAH: /₴|грн|uah|грив/iu,
};

/** Простий запис («кава 65», «таксі 240 вчора») — правила впорались, AI не потрібен. */
export function isSimpleEntry(text: string, entry: ParsedEntry): boolean {
  if (entry.kind !== 'transaction' || entry.amount.kind !== 'exact' || !entry.categoryId)
    return false;
  return text.trim().split(/\s+/).length <= 3;
}

function categoryKindOk(
  ctx: AiEntryContext,
  categoryId: string | null,
  type: 'expense' | 'income',
) {
  return categoryId !== null && ctx.categories.some((c) => c.id === categoryId && c.kind === type);
}

interface Combined {
  entry: ParsedEntry;
  categorySource: AiEntryResult['categorySource'];
  ruleId: string | null;
}

/** Правило користувача перекриває категорію з AI/словника (SPEC M5: спершу правила). */
function applyUserRule(
  ctx: AiEntryContext,
  entry: ParsedEntry,
  merchant: string | null,
  source: AiEntryResult['categorySource'],
): Combined {
  if (entry.kind !== 'transaction' || !ctx.rules || ctx.rules.length === 0)
    return { entry, categorySource: source, ruleId: null };
  const rule = matchCategoryRule(`${entry.raw} ${merchant ?? ''}`, ctx.rules);
  if (!rule || !categoryKindOk(ctx, rule.categoryId, entry.type))
    return { entry, categorySource: source, ruleId: null };
  return {
    entry: { ...entry, categoryId: rule.categoryId },
    categorySource: 'rule',
    ruleId: rule.id,
  };
}

function combine(
  ctx: AiEntryContext,
  text: string,
  rules: ParsedEntry,
  ai: AiOutput,
): { entry: ParsedEntry; review: ReviewField[]; confidence: number } | null {
  const review: ReviewField[] = [];
  let confidence = ai.confidence;

  // --- сума: детерміновані перевірки сильніші за модель ---
  let amount: ParsedAmount;
  if (rules.kind !== 'error' && rules.amount.kind === 'ambiguous') {
    amount = rules.amount; // «1,250» — завжди перепитуємо (рішення 22)
  } else if (ai.amount !== null && amountsInText(text).has(normDecimal(ai.amount))) {
    amount = { kind: 'exact', value: normDecimal(ai.amount) };
    // сума лише словами («сто гривень») — просимо перевірити картку
    if (!digitAmountsInText(text).has(normDecimal(ai.amount))) review.push('amount');
  } else if (rules.kind !== 'error') {
    amount = rules.amount; // модель «придумала» суму — беремо з тексту
    if (ai.amount !== null) review.push('amount');
    confidence = Math.min(confidence, 0.5);
  } else {
    return null;
  }

  const base = rules.kind === 'error' ? null : rules;
  let currency = base?.currency ?? null;
  if (!currency && ai.currency && CURRENCY_HINTS[ai.currency]?.test(text)) currency = ai.currency;

  let localDate = base?.localDate ?? ai.date;
  if (base?.localDate && ai.date && ai.date !== base.localDate) {
    localDate = base.localDate;
    review.push('date');
  }
  // модель вже прибрала суму/дату/рахунок; null — справді нічого не лишилось
  const note = ai.note;
  const common = { amount, currency, localDate, note, raw: text.trim() };
  const accountOk = (id: string | null): id is string =>
    id !== null && ctx.accounts.some((a: Account) => a.id === id);

  if (ai.kind === 'transfer') {
    const from = accountOk(ai.fromAccountId)
      ? ai.fromAccountId
      : base?.kind === 'transfer'
        ? base.fromAccountId
        : null;
    const to = accountOk(ai.toAccountId)
      ? ai.toAccountId
      : base?.kind === 'transfer'
        ? base.toAccountId
        : null;
    return {
      entry: { kind: 'transfer', ...common, fromAccountId: from, toAccountId: to },
      review,
      confidence,
    };
  }
  const type = ai.kind === 'income' ? 'income' : 'expense';
  const rulesCategory = base?.kind === 'transaction' ? base.categoryId : null;
  const categoryId = categoryKindOk(ctx, ai.categoryId, type)
    ? ai.categoryId
    : categoryKindOk(ctx, rulesCategory, type)
      ? rulesCategory
      : null;
  const accountId = accountOk(ai.accountId)
    ? ai.accountId
    : base?.kind === 'transaction'
      ? base.accountId
      : null;
  return {
    entry: { kind: 'transaction', type, ...common, accountId, categoryId },
    review,
    confidence,
  };
}

/**
 * Текст → запис (SPEC M10 «Parser»): спершу детермінований розбір, далі модель
 * (temperature 0, JSON Schema, валідація, 1 повтор), при відмові — правила (regex-fallback).
 * Результат ЗАВЖДИ йде в картку-чернетку: автозбереження немає (рішення фази 5).
 */
export async function parseEntryWithAi(
  text: string,
  ctx: AiEntryContext,
  deps: { provider: AiProvider | null; now?: () => number; onSecurity?: InjectionLogger },
): Promise<AiEntryResult> {
  const clock = deps.now ?? Date.now;
  const input = text.length > MAX_ENTRY_TEXT ? text.slice(0, MAX_ENTRY_TEXT) : text;
  reportInjection(deps.onSecurity, 'entry', input);
  for (const name of [...ctx.accounts.map((a) => a.name), ...ctx.categories.map((c) => c.name)])
    reportInjection(deps.onSecurity, 'entry', name);
  const rules = parseEntryText(input, ctx);
  const calls: AiCallRecord[] = [];
  const rulesSource = rules.kind === 'transaction' && rules.categoryId ? 'keywords' : null;
  const viaRules = (fallback: NonNullable<AiEntryResult['fallback']>): AiEntryResult => {
    const c = applyUserRule(ctx, rules, null, rulesSource);
    return {
      ...c,
      merchant: null,
      confidence: null,
      parser: 'rules',
      fallback,
      review: [],
      calls,
    };
  };

  if (!deps.provider) return viaRules('no_provider');
  if (rules.kind !== 'error' && isSimpleEntry(input, rules)) return viaRules('simple');

  const provider = deps.provider;
  const { user, aliases } = buildEntryPrompt({
    text: input,
    today: ctx.today,
    baseCurrency: ctx.baseCurrency,
    accounts: ctx.accounts,
    categories: ctx.categories,
  });
  let lastFailure: 'provider_error' | 'invalid_output' = 'provider_error';
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = clock();
    try {
      const res = await provider.completeJson({
        purpose: 'parse_entry',
        system: ENTRY_SYSTEM_PROMPT,
        user:
          attempt === 0
            ? user
            : `${user}\n\nPrevious answer was invalid (${lastFailure}). Return JSON matching the schema exactly.`,
        schemaName: ENTRY_SCHEMA_NAME,
        schema: ENTRY_SCHEMA,
      });
      const checked = validateAiOutput(res.content, aliases, ctx.today);
      calls.push({
        purpose: 'parse_entry',
        provider: provider.name,
        model: res.model,
        promptVersion: ENTRY_PROMPT_VERSION,
        status: checked.ok ? 'ok' : 'invalid',
        error: checked.ok ? null : `invalid:${checked.reason}`,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        audioSeconds: null,
        costUsd: provider.estimateCostUsd(res.model, res.usage),
        latencyMs: Math.max(0, Math.round(clock() - started)),
      });
      if (!checked.ok) {
        lastFailure = 'invalid_output';
        continue;
      }
      const ai = checked.value;
      if (ai.kind === 'unknown' && rules.kind !== 'error') return viaRules('ai_unsure');
      const combined = ai.kind === 'unknown' ? null : combine(ctx, input, rules, ai);
      if (!combined) {
        if (rules.kind !== 'error') return viaRules('ai_unsure');
        return { ...viaRules('ai_unsure'), parser: 'ai', confidence: ai.confidence };
      }
      const aiSource =
        combined.entry.kind === 'transaction' && combined.entry.categoryId
          ? combined.entry.categoryId === ai.categoryId
            ? 'ai'
            : 'keywords'
          : null;
      const c = applyUserRule(ctx, combined.entry, ai.merchant, aiSource);
      return {
        ...c,
        merchant: ai.merchant,
        confidence: combined.confidence,
        parser: 'ai',
        fallback: null,
        review: combined.review,
        calls,
      };
    } catch (error) {
      const kind = error instanceof AiProviderError ? error.kind : 'unavailable';
      calls.push({
        purpose: 'parse_entry',
        provider: provider.name,
        model: 'unknown',
        promptVersion: ENTRY_PROMPT_VERSION,
        status: 'error',
        error: `${kind}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
        inputTokens: null,
        outputTokens: null,
        audioSeconds: null,
        costUsd: 0,
        latencyMs: Math.max(0, Math.round(clock() - started)),
      });
      lastFailure = 'provider_error';
      // Фаза 10: тимчасові збої вже повторила обгортка withRetry (з бюджетом часу); тут повторюємо
      // лише невалідну відповідь моделі, а збій провайдера → одразу правила.
      break;
    }
  }
  return viaRules(lastFailure);
}
