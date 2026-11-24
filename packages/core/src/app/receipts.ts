import { type Money, money } from '../money/money.js';
import type { LocalDate } from '../time/local-date.js';
import { NotFoundError, ValidationError } from './errors.js';
import type { Receipt, SimilarReceipt, Transaction } from './model.js';
import type { FinanceRepository, ReceiptParseRecord } from './ports.js';

/**
 * Чеки (SPEC M4, фаза 6). Фото → приватний Storage → vision-модель (у боті, `@crab/ai`) →
 * позиції з категоріями → картка → «Зберегти» → по транзакції на категорію.
 */

export const MAX_RECEIPT_IMAGE_BYTES = 10 * 1024 * 1024;
export const RECEIPT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type ReceiptMimeType = (typeof RECEIPT_MIME_TYPES)[number];

/** Допуск «сума позицій ↔ сума чека» (округлення): 1 мін. одиниця на позицію, не більше 10. */
export function receiptTolerance(itemCount: number): bigint {
  return BigInt(Math.min(10, Math.max(1, itemCount)));
}

/** Різниця «сума чека − сума позицій». */
export function receiptMismatch(
  totalMinor: bigint,
  items: readonly { readonly amountMinor: bigint }[],
): bigint {
  return totalMinor - items.reduce((s, i) => s + i.amountMinor, 0n);
}

/** Суми позицій сходяться із сумою чека в межах допуску (без позицій — завжди так). */
export function receiptSumOk(
  totalMinor: bigint,
  items: readonly { readonly amountMinor: bigint }[],
): boolean {
  if (items.length === 0) return true;
  const diff = receiptMismatch(totalMinor, items);
  return (diff < 0n ? -diff : diff) <= receiptTolerance(items.length);
}

export interface ReceiptGroup<T> {
  readonly categoryId: string | null;
  /** Сума групи після розподілу залишку округлення (найбільша група отримує різницю). */
  readonly amountMinor: bigint;
  readonly items: readonly T[];
}

/**
 * Групи «категорія → сума» — так само, як рахує confirm_receipt у БД: порядок за першою позицією,
 * залишок округлення йде в найбільшу групу, тож сума груп = сумі чека.
 */
export function receiptGroups<
  T extends { readonly amountMinor: bigint; readonly categoryId: string | null },
>(totalMinor: bigint, items: readonly T[]): ReceiptGroup<T>[] {
  if (items.length === 0) return [{ categoryId: null, amountMinor: totalMinor, items: [] }];
  const map = new Map<
    string,
    { categoryId: string | null; sum: bigint; first: number; items: T[] }
  >();
  items.forEach((item, index) => {
    const key = item.categoryId ?? 'none';
    const g = map.get(key) ?? { categoryId: item.categoryId, sum: 0n, first: index, items: [] };
    g.sum += item.amountMinor;
    g.items.push(item);
    map.set(key, g);
  });
  const groups = [...map.values()].sort((a, b) => a.first - b.first);
  const diff = receiptMismatch(totalMinor, items);
  const biggest = [...groups].sort((a, b) =>
    b.sum > a.sum ? 1 : b.sum < a.sum ? -1 : a.first - b.first,
  )[0];
  return groups.map((g) => ({
    categoryId: g.categoryId,
    amountMinor: g === biggest ? g.sum + diff : g.sum,
    items: g.items,
  }));
}

/** sha256 файлу (hex) — WebCrypto: Node, Deno і браузер. */
export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Позиція чека у вигляді для груп/перевірок. */
export function itemAmounts(receipt: Receipt) {
  return receipt.items.map((i) => ({ ...i, amountMinor: i.amount.amount }));
}

export function createReceiptService(repo: FinanceRepository) {
  return {
    list: (householdId: string, limit = 50) => repo.listReceipts(householdId, limit),
    get: (id: string) => repo.getReceipt(id),
    /** Тимчасове посилання на фото (за замовчуванням 5 хв). */
    imageUrl: (path: string, expiresInSec = 300) => repo.receiptImageUrl(path, expiresInSec),
    transactions: (receiptId: string) => repo.transactionsOfReceipt(receiptId),

    /** Новий чек: хеш, рядок receipts, фото у приватний бакет. */
    async start(input: {
      householdId: string;
      image: Uint8Array;
      mimeType: string;
      isShared?: boolean;
      source?: 'telegram' | 'web';
    }): Promise<Receipt> {
      if (input.image.byteLength === 0) throw new ValidationError('image', 'required');
      if (input.image.byteLength > MAX_RECEIPT_IMAGE_BYTES)
        throw new ValidationError('image', 'too_large');
      const mime = RECEIPT_MIME_TYPES.find((m) => m === input.mimeType);
      if (!mime) throw new ValidationError('image', 'invalid');
      const receipt = await repo.createReceipt({
        householdId: input.householdId,
        imageHash: await sha256Hex(input.image),
        mimeType: mime,
        isShared: input.isShared ?? true,
        source: input.source ?? 'telegram',
      });
      if (!receipt.storagePath) throw new NotFoundError('Receipt path missing');
      await repo.uploadReceiptImage(receipt.storagePath, input.image, mime);
      return receipt;
    },

    /** Зберегти результат розпізнавання (або позначити, що не вдалося). */
    async saveParse(receiptId: string, parse: ReceiptParseRecord): Promise<Receipt> {
      if (parse.items.length > 200) throw new ValidationError('items', 'too_many');
      for (const item of parse.items) {
        if (item.name.trim() === '' || item.name.length > 120)
          throw new ValidationError('items', 'invalid');
        if (item.amountMinor === 0n) throw new ValidationError('items', 'invalid');
      }
      if (parse.totalMinor !== null && parse.totalMinor <= 0n)
        throw new ValidationError('total', 'invalid');
      return repo.setReceiptParse(receiptId, parse);
    },

    similar: (receiptId: string): Promise<SimilarReceipt[]> => repo.findSimilarReceipts(receiptId),

    /**
     * Зберегти чек: категорії позицій після правок, рахунок, за потреби — виправлені сума/дата.
     * Сума позицій має збігатися із сумою чека (допуск округлення), інакше ValidationError.
     */
    async confirm(input: {
      receiptId: string;
      accountId: string;
      items?: readonly { id: string; categoryId: string | null }[];
      total?: Money | null;
      purchasedOn?: LocalDate | null;
      merchant?: string | null;
    }): Promise<Transaction[]> {
      const receipt = await repo.getReceipt(input.receiptId);
      if (!receipt) throw new NotFoundError('Receipt not found');
      const totalMinor = input.total?.amount ?? receipt.total?.amount ?? null;
      if (totalMinor === null || totalMinor <= 0n) throw new ValidationError('total', 'required');
      if (receipt.status === 'parsed' && !receiptSumOk(totalMinor, itemAmounts(receipt)))
        throw new ValidationError('total', 'receipt_sum_mismatch');
      return repo.confirmReceipt({
        receiptId: input.receiptId,
        accountId: input.accountId,
        items: input.items ?? [],
        totalMinor: input.total ? input.total.amount : null,
        purchasedOn: input.purchasedOn ?? null,
        merchant: input.merchant?.trim() ? input.merchant.trim().slice(0, 80) : null,
      });
    },

    /** Скасувати чек і прибрати фото (збережений — разом з його транзакціями). */
    async discard(receiptId: string): Promise<void> {
      const path = await repo.discardReceipt(receiptId);
      if (path) await repo.removeReceiptImage(path).catch(() => undefined);
    },

    /** Сума позицій у валюті чека. */
    itemsTotal(receipt: Receipt): Money | null {
      const currency = receipt.total?.currency ?? receipt.items[0]?.amount.currency;
      if (!currency) return null;
      return money(
        receipt.items.reduce((s, i) => s + i.amount.amount, 0n),
        currency,
      );
    },
  };
}

export type ReceiptService = ReturnType<typeof createReceiptService>;
