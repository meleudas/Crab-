import {
  type Category,
  type CategoryRule,
  type CurrencyCode,
  type LocalDate,
  addDays,
  isCurrencyCode,
  matchCategory,
  matchCategoryRule,
  minorUnitFactor,
  normalizeWord,
  receiptSumOk,
} from '@crab/core';
import { type AiCallRecord, type AiProvider, AiProviderError } from './provider.js';
import { type InjectionLogger, reportInjection, sanitizeModelText } from './security.js';
import {
  RECEIPT_PROMPT_VERSION,
  RECEIPT_SCHEMA,
  RECEIPT_SCHEMA_NAME,
  RECEIPT_SYSTEM_PROMPT,
  buildReceiptPrompt,
} from './receipt-prompt.js';

/** Фото чека (SPEC M4, фаза 6): vision-модель → перевірені поля, позиції з категоріями. */

export type ReceiptReviewField = 'merchant' | 'date' | 'total' | 'items';
export type ItemCategorySource = 'rule' | 'ai' | 'keywords' | null;

export interface ParsedReceiptItem {
  readonly name: string;
  readonly quantity: string | null;
  /** Сума рядка в мінімальних одиницях; знижка — відʼємна. */
  readonly amountMinor: bigint;
  readonly categoryId: string | null;
  readonly categorySource: ItemCategorySource;
  readonly ruleId: string | null;
  /** Модель не впевнена в рядку — показати «потребує уточнення». */
  readonly needsReview: boolean;
}

export interface ParsedReceipt {
  readonly merchant: string | null;
  readonly purchasedOn: LocalDate;
  readonly currency: CurrencyCode;
  readonly totalMinor: bigint;
  readonly fiscalNumber: string | null;
  readonly confidence: number;
  readonly items: readonly ParsedReceiptItem[];
  /** Поля, які треба перевірити (не прочитано, модель не впевнена, не сходиться). */
  readonly review: readonly ReceiptReviewField[];
}

export type ReceiptParseResult =
  | { readonly ok: true; readonly receipt: ParsedReceipt; readonly calls: readonly AiCallRecord[] }
  | {
      readonly ok: false;
      /** not_receipt — на фото не чек; unavailable — AI недоступний; invalid — дві невалідні відповіді. */
      readonly reason: 'not_receipt' | 'unavailable' | 'invalid';
      readonly calls: readonly AiCallRecord[];
    };

export interface ReceiptContext {
  readonly today: LocalDate;
  readonly baseCurrency: CurrencyCode;
  readonly categories: readonly Category[];
  readonly rules?: readonly CategoryRule[];
}

/** «245.50» / «245,50» / «-12.5» / «1 250.00» → мінімальні одиниці; інакше null. */
const emptyToNull = (s: string | null | undefined): string | null =>
  s === undefined || s === null || s === '' ? null : s;

export function decimalToMinor(value: string, currency: CurrencyCode): bigint | null {
  const s = value.replace(/[\s\u00a0]/g, '').replace(',', '.');
  const m = /^(-?)(\d{1,9})(?:\.(\d{1,3}))?$/.exec(s);
  if (!m) return null;
  const factor = minorUnitFactor(currency);
  const digits = factor === 1n ? 0 : String(factor).length - 1;
  const frac = (m[3] ?? '').padEnd(3, '0');
  // округлюємо третій знак (ціни за кг) до копійок half-up
  let minor = BigInt(m[2] ?? '0') * factor + BigInt(frac.slice(0, digits) || '0');
  if (digits < 3 && Number(frac[digits] ?? '0') >= 5) minor += 1n;
  return m[1] === '-' ? -minor : minor;
}

interface RawItem {
  name: string;
  quantity: string | null;
  amount: string;
  category_id: string | null;
  uncertain: boolean;
}

interface RawReceipt {
  is_receipt: boolean;
  merchant: string | null;
  date: string | null;
  currency: string | null;
  total: string | null;
  fiscal_number: string | null;
  items: RawItem[];
  uncertain_fields: string[];
  confidence: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const strOrNull = (v: unknown) => v === null || typeof v === 'string';

/** Перевірка форми відповіді (не довіряємо structured output наосліп). */
export function checkReceiptShape(content: string): RawReceipt | null {
  let data: unknown;
  try {
    data = JSON.parse(content);
  } catch {
    return null;
  }
  if (!isObj(data)) return null;
  const okTop =
    typeof data.is_receipt === 'boolean' &&
    strOrNull(data.merchant) &&
    strOrNull(data.date) &&
    strOrNull(data.currency) &&
    strOrNull(data.total) &&
    strOrNull(data.fiscal_number) &&
    Array.isArray(data.items) &&
    Array.isArray(data.uncertain_fields) &&
    typeof data.confidence === 'number';
  if (!okTop) return null;
  const items = data.items as unknown[];
  if (items.length > 200) return null;
  for (const it of items) {
    if (
      !isObj(it) ||
      typeof it.name !== 'string' ||
      !strOrNull(it.quantity) ||
      typeof it.amount !== 'string' ||
      !strOrNull(it.category_id) ||
      typeof it.uncertain !== 'boolean'
    )
      return null;
  }
  return data as unknown as RawReceipt;
}

/** Категорія рядка: моє правило → AI (лише витратна категорія зі списку) → словник → null. */
function itemCategory(
  name: string,
  aiAlias: string | null,
  aliases: ReadonlyMap<string, string>,
  ctx: ReceiptContext,
): { categoryId: string | null; source: ItemCategorySource; ruleId: string | null } {
  const active = ctx.categories.filter((c) => !c.archived && c.kind === 'expense');
  const rule = ctx.rules ? matchCategoryRule(name, ctx.rules) : null;
  if (rule && active.some((c) => c.id === rule.categoryId))
    return { categoryId: rule.categoryId, source: 'rule', ruleId: rule.id };
  const aiId = aiAlias ? aliases.get(aiAlias) : undefined;
  if (aiId && active.some((c) => c.id === aiId))
    return { categoryId: aiId, source: 'ai', ruleId: null };
  for (const word of name.split(/[\s,.;:/()]+/)) {
    const hit = normalizeWord(word).length >= 3 ? matchCategory(word, active) : null;
    if (hit) return { categoryId: hit.id, source: 'keywords', ruleId: null };
  }
  return { categoryId: null, source: null, ruleId: null };
}

/** Звести сиру відповідь до ParsedReceipt з перевірками. */
export function validateReceipt(
  raw: RawReceipt,
  aliases: ReadonlyMap<string, string>,
  ctx: ReceiptContext,
): ParsedReceipt | null {
  if (!raw.is_receipt) return null;
  const review = new Set<ReceiptReviewField>();
  for (const f of raw.uncertain_fields) {
    if (f === 'merchant' || f === 'date' || f === 'total') review.add(f);
  }
  const currency: CurrencyCode =
    raw.currency && isCurrencyCode(raw.currency) ? raw.currency : ctx.baseCurrency;

  const items: ParsedReceiptItem[] = [];
  for (const it of raw.items) {
    const name = sanitizeModelText(it.name.replace(/\s+/g, ' ').trim(), 120);
    const amountMinor = decimalToMinor(it.amount, currency);
    if (!name || amountMinor === null || amountMinor === 0n) {
      review.add('items'); // нечитабельний рядок не вигадуємо — просимо перевірити
      continue;
    }
    const cat = itemCategory(name, it.category_id, aliases, ctx);
    items.push({
      name,
      quantity: emptyToNull(it.quantity?.trim()),
      amountMinor,
      categoryId: cat.categoryId,
      categorySource: cat.source,
      ruleId: cat.ruleId,
      needsReview: it.uncertain,
    });
  }
  if (items.some((i) => i.needsReview)) review.add('items');

  const itemsSum = items.reduce((s, i) => s + i.amountMinor, 0n);
  let totalMinor = raw.total ? decimalToMinor(raw.total, currency) : null;
  if (totalMinor === null || totalMinor <= 0n) {
    if (itemsSum <= 0n) return null; // ні суми, ні позицій — нема чого показати
    totalMinor = itemsSum;
    review.add('total');
  }
  if (items.length === 0) review.add('items');
  else if (!receiptSumOk(totalMinor, items)) review.add('total');

  // дата: як надруковано; не з майбутнього і не старша за рік, інакше — сьогодні з позначкою
  let purchasedOn: LocalDate = ctx.today;
  if (raw.date && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)) {
    const d = raw.date as LocalDate;
    if (d <= addDays(ctx.today, 1) && d >= addDays(ctx.today, -366)) purchasedOn = d;
    else review.add('date');
  } else {
    review.add('date');
  }

  const merchant = emptyToNull(
    raw.merchant ? sanitizeModelText(raw.merchant.replace(/\s+/g, ' ').trim(), 80) : null,
  );
  if (!merchant) review.add('merchant');
  const fiscal = emptyToNull(raw.fiscal_number?.replace(/\s+/g, '').slice(0, 40));
  return {
    merchant,
    purchasedOn,
    currency,
    totalMinor,
    fiscalNumber: fiscal,
    confidence: Math.min(1, Math.max(0, raw.confidence)),
    items,
    review: [...review],
  };
}

/**
 * Розпізнати чек. На відміну від тексту, правил-замінника немає: без AI фото не розібрати,
 * тож помилка провайдера → `unavailable` (бот пропонує ввести суму текстом).
 */
export async function parseReceiptWithAi(
  image: { data: Uint8Array; mimeType: string },
  ctx: ReceiptContext,
  deps: { provider: AiProvider; now?: () => number; onSecurity?: InjectionLogger },
): Promise<ReceiptParseResult> {
  const clock = deps.now ?? Date.now;
  const calls: AiCallRecord[] = [];
  for (const c of ctx.categories) reportInjection(deps.onSecurity, 'receipt', c.name);
  const { user, aliases } = buildReceiptPrompt(ctx);
  let reason: 'unavailable' | 'invalid' = 'unavailable';
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = clock();
    try {
      const res = await deps.provider.completeJson({
        purpose: 'parse_receipt',
        system: RECEIPT_SYSTEM_PROMPT,
        user:
          attempt === 0
            ? user
            : `${user}\n\nPrevious answer was invalid. Return JSON matching the schema exactly.`,
        schemaName: RECEIPT_SCHEMA_NAME,
        schema: RECEIPT_SCHEMA,
        images: [image],
      });
      const raw = checkReceiptShape(res.content);
      const parsed = raw ? validateReceipt(raw, aliases, ctx) : null;
      const notReceipt = raw !== null && parsed === null;
      calls.push({
        purpose: 'parse_receipt',
        provider: deps.provider.name,
        model: res.model,
        promptVersion: RECEIPT_PROMPT_VERSION,
        status: raw ? 'ok' : 'invalid',
        error: raw ? null : 'invalid:shape',
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        audioSeconds: null,
        costUsd: deps.provider.estimateCostUsd(res.model, res.usage),
        latencyMs: Math.max(0, Math.round(clock() - started)),
      });
      if (parsed) return { ok: true, receipt: parsed, calls };
      if (notReceipt) return { ok: false, reason: 'not_receipt', calls };
      reason = 'invalid';
    } catch (error) {
      const kind = error instanceof AiProviderError ? error.kind : 'unavailable';
      calls.push({
        purpose: 'parse_receipt',
        provider: deps.provider.name,
        model: 'unknown',
        promptVersion: RECEIPT_PROMPT_VERSION,
        status: 'error',
        error: `${kind}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
        inputTokens: null,
        outputTokens: null,
        audioSeconds: null,
        costUsd: 0,
        latencyMs: Math.max(0, Math.round(clock() - started)),
      });
      reason = 'unavailable';
      break; // фаза 10: тимчасові збої повторює withRetry (у межах бюджету часу vision)
    }
  }
  return { ok: false, reason, calls };
}
