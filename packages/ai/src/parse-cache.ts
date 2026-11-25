import { type Account, type Category, type CategoryRule, sha256Hex } from '@crab/core';
import { ENTRY_PROMPT_VERSION } from './entry-prompt.js';
import { type AiEntryContext, type AiEntryResult, parseEntryWithAi } from './entry-parser.js';
import type { AiProvider } from './provider.js';
import type { InjectionLogger } from './security.js';
import {
  type ReceiptContext,
  type ReceiptParseResult,
  parseReceiptWithAi,
} from './receipt-parser.js';
import { RECEIPT_PROMPT_VERSION } from './receipt-prompt.js';

export const PARSE_ENTRY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PARSE_RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type AiParsePurpose = 'parse_entry' | 'parse_receipt';

export interface AiParseCacheKey {
  readonly userId: string;
  readonly householdId: string;
  readonly purpose: AiParsePurpose;
  readonly contentHash: string;
  readonly rulesVersion: string;
  readonly promptVersion: string;
  readonly model: string;
}

export type AiParseCacheLookup =
  { readonly found: true; readonly value: unknown } | { readonly found: false };

export interface AiParseCacheStore {
  get(key: AiParseCacheKey): Promise<AiParseCacheLookup>;
  set(key: AiParseCacheKey, result: unknown, ttlMs: number): Promise<void>;
}

/** Нормалізація тексту запису: регістр, пробіли — однаковий рядок дає той самий хеш. */
export function normalizeEntryText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Версія контексту, від якого залежить результат: особисті правила користувача,
 * каталог категорій і рахунків (вони потрапляють у промпт як аліаси).
 */
export async function rulesVersion(input: {
  readonly rules?: readonly CategoryRule[] | undefined;
  readonly categories?: readonly Category[] | undefined;
  readonly accounts?: readonly Account[] | undefined;
}): Promise<string> {
  const rules = [...(input.rules ?? [])].map((r) => `${r.pattern}\t${r.categoryId}`).sort();
  const categories = [...(input.categories ?? [])]
    .filter((c) => !c.archived)
    .map((c) => `${c.id}\t${c.name}\t${c.kind}\t${c.parentId ?? ''}`)
    .sort();
  const accounts = [...(input.accounts ?? [])]
    .filter((a) => !a.archived)
    .map((a) => `${a.id}\t${a.name}\t${a.currency}`)
    .sort();
  return sha256Hex(new TextEncoder().encode(JSON.stringify({ rules, categories, accounts })));
}

export async function contentHashOfText(text: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(normalizeEntryText(text)));
}

/** bigint у JSON (суми чека в мінімальних одиницях) — рядком, щоб не втратити точність. */
export function encodeCachedValue(value: unknown): unknown {
  if (typeof value === 'bigint') return { $b: value.toString() };
  if (Array.isArray(value)) return value.map(encodeCachedValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = encodeCachedValue(v);
    return out;
  }
  return value;
}

export function decodeCachedValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeCachedValue);
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (Object.keys(rec).length === 1 && typeof rec.$b === 'string' && /^-?\d+$/.test(rec.$b))
      return BigInt(rec.$b);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) out[k] = decodeCachedValue(v);
    return out;
  }
  return value;
}

function isAiEntryResult(value: unknown): value is AiEntryResult {
  if (!value || typeof value !== 'object') return false;
  const v = value as AiEntryResult;
  return (
    v.parser === 'ai' && typeof v.entry === 'object' && 'kind' in v.entry && Array.isArray(v.calls)
  );
}

function isReceiptSuccess(value: unknown): value is Extract<ReceiptParseResult, { ok: true }> {
  if (!value || typeof value !== 'object') return false;
  const v = value as ReceiptParseResult;
  return v.ok && 'receipt' in v && typeof v.receipt.totalMinor === 'bigint';
}

export interface CachedParseDeps {
  readonly store: AiParseCacheStore;
  readonly userId: string;
  readonly householdId: string;
  /** Заявлена модель (з конфігу), щоб ключ не залежав від відповіді провайдера. */
  readonly model: string;
}

/**
 * Розбір тексту з кешем. У кеш потрапляє лише успішний AI-результат (не правила,
 * не помилки) — саме він коштує грошей. Ключ: користувач + хеш тексту + версія
 * правил/каталогу + версія промпту + модель.
 */
export async function parseEntryWithAiCached(
  text: string,
  ctx: AiEntryContext,
  deps: {
    provider: AiProvider | null;
    now?: () => number;
    onSecurity?: InjectionLogger;
  } & CachedParseDeps,
): Promise<AiEntryResult> {
  const key: AiParseCacheKey = {
    userId: deps.userId,
    householdId: deps.householdId,
    purpose: 'parse_entry',
    contentHash: await contentHashOfText(text),
    rulesVersion: await rulesVersion({
      rules: ctx.rules,
      categories: ctx.categories,
      accounts: ctx.accounts,
    }),
    promptVersion: ENTRY_PROMPT_VERSION,
    model: deps.model,
  };
  const lookup = await deps.store.get(key);
  if (lookup.found) {
    const hit = decodeCachedValue(lookup.value);
    if (isAiEntryResult(hit)) return { ...hit, calls: [] };
  }
  const result = await parseEntryWithAi(text, ctx, deps);
  if (result.parser === 'ai' && result.fallback === null)
    await deps.store.set(key, encodeCachedValue(result), PARSE_ENTRY_TTL_MS);
  return result;
}

/**
 * Розбір чека з кешем за sha256 фото. Ключ також містить користувача і версію
 * правил (навчання категорій на позиціях).
 */
export async function parseReceiptWithAiCached(
  image: { data: Uint8Array; mimeType: string; hash: string },
  ctx: ReceiptContext,
  deps: {
    provider: AiProvider;
    now?: () => number;
    onSecurity?: InjectionLogger;
  } & CachedParseDeps,
): Promise<ReceiptParseResult> {
  const key: AiParseCacheKey = {
    userId: deps.userId,
    householdId: deps.householdId,
    purpose: 'parse_receipt',
    contentHash: image.hash,
    rulesVersion: await rulesVersion({ rules: ctx.rules, categories: ctx.categories }),
    promptVersion: RECEIPT_PROMPT_VERSION,
    model: deps.model,
  };
  const lookup = await deps.store.get(key);
  if (lookup.found) {
    const hit = decodeCachedValue(lookup.value);
    if (isReceiptSuccess(hit)) return { ...hit, calls: [] };
  }
  const result = await parseReceiptWithAi(
    { data: image.data, mimeType: image.mimeType },
    ctx,
    deps,
  );
  if (result.ok) await deps.store.set(key, encodeCachedValue(result), PARSE_RECEIPT_TTL_MS);
  return result;
}

/** In-memory сховище для тестів і запасний варіант без БД. */
export function createMemoryAiParseCache(): AiParseCacheStore & { readonly size: number } {
  const data = new Map<string, { value: unknown; expiresAt: number }>();
  const id = (k: AiParseCacheKey) =>
    [
      k.userId,
      k.householdId,
      k.purpose,
      k.contentHash,
      k.rulesVersion,
      k.promptVersion,
      k.model,
    ].join('|');
  return {
    get size() {
      return data.size;
    },
    get(key) {
      const row = data.get(id(key));
      if (!row) return Promise.resolve({ found: false });
      if (row.expiresAt <= Date.now()) {
        data.delete(id(key));
        return Promise.resolve({ found: false });
      }
      return Promise.resolve({ found: true, value: row.value });
    },
    set(key, result, ttlMs) {
      data.set(id(key), { value: result, expiresAt: Date.now() + ttlMs });
      return Promise.resolve();
    },
  };
}
