import {
  type AiProvider,
  OPENROUTER_DEFAULT_VISION_MODEL,
  parseReceiptWithAiCached,
} from '@crab/ai';
import { onAiInjection } from './ai-security.js';
import {
  type Account,
  type Category,
  type CurrencyCode,
  DomainError,
  type FinanceServices,
  type Household,
  type LocalDate,
  type Receipt,
  type ReceiptItem,
  ValidationError,
  addDays,
  money,
  parseAmountText,
  parseMoney,
  receiptGroups,
  receiptMismatch,
  receiptSumOk,
  ruleSubject,
  type RateLimitResult,
} from '@crab/core';
import type { BotSession } from './backend.js';
import type { Draft, DraftPayload, DraftReceipt } from './drafts.js';
import type { InlineButton, InlineKeyboard, TelegramApi, TgMessage } from './telegram.js';
import * as T from './texts.js';

/** Контекст апдейту (той самий, що в bot.ts). */
export interface FlowCtx {
  readonly chatId: number;
  readonly session: BotSession;
  readonly services: FinanceServices;
  readonly household: Household;
  readonly today: LocalDate;
  accounts(): Promise<Account[]>;
  categories(): Promise<Category[]>;
}

export interface ReceiptFlowDeps {
  readonly telegram: TelegramApi;
  readonly ai: AiProvider | null;
  readonly visionModel?: string;
  readonly log: { error(message: string, error: unknown): void };
  /** Чи не вичерпано денний ліміт AI household. */
  aiAllowed(ctx: FlowCtx): Promise<boolean>;
  /** Фаза 10: ліміт частоти AI household; не null — понад ліміт. */
  aiRate?(ctx: FlowCtx): Promise<RateLimitResult | null>;
  /** Попередження бюджету в картці після збереження (і claim, щоб push не дублював). */
  budgetWarning(
    ctx: FlowCtx,
    date: LocalDate,
    categoryIds: readonly (string | null)[],
  ): Promise<string | null>;
  /** Після збереження: розібрати чергу алертів для інших учасників. */
  afterSave(): Promise<void>;
}

/** Telegram віддає ботам файли до 20 МБ; Storage-бакет приймає до 10 МБ. */
export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;
const MAX_ITEM_LINES = 25;
const ITEMS_PER_PAGE = 8;

const btn = (text: string, data: string): InlineButton => ({ text, callback_data: data });
const rows = <X>(items: readonly X[], size: number): X[][] => {
  const out: X[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

export function createReceiptFlow(deps: ReceiptFlowDeps) {
  const { telegram, log } = deps;

  async function edit(chatId: number, messageId: number, text: string, keyboard?: InlineKeyboard) {
    await telegram.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: keyboard ?? { inline_keyboard: [] },
    });
  }

  /** Поточні категорії позицій з урахуванням правок. */
  function effectiveItems(receipt: Receipt, r: DraftReceipt) {
    return receipt.items.map((i) => {
      const key = String(i.position);
      const categoryId = key in r.edits ? (r.edits[key] ?? null) : i.categoryId;
      return {
        ...i,
        categoryId,
        amountMinor: i.amount.amount,
        edited: categoryId !== i.categoryId,
      };
    });
  }

  function totalOf(receipt: Receipt, r: DraftReceipt): bigint | null {
    return r.total !== null ? BigInt(r.total) : (receipt.total?.amount ?? null);
  }

  async function load(ctx: FlowCtx, d: Draft) {
    const r = d.payload.receipt;
    if (!r) throw new Error('not a receipt draft');
    const receipt = await ctx.services.receipts.get(r.receiptId);
    if (!receipt) throw new DomainError('NOT_FOUND', 'Receipt not found');
    return { r, receipt };
  }

  // ------------------------------------------------------------- картка
  async function cardLines(ctx: FlowCtx, d: Draft): Promise<string[]> {
    const { r, receipt } = await load(ctx, d);
    const accounts = await ctx.accounts();
    const categories = await ctx.categories();
    const currency = receipt.total?.currency ?? ctx.household.settings.baseCurrency;
    const total = totalOf(receipt, r);
    const items = effectiveItems(receipt, r);
    const lines: string[] = [];
    lines.push(
      `🧾 Чек${receipt.merchant ? ` · ${receipt.merchant}` : ''} · ${total !== null ? T.money(money(total, currency)) : '—'}`,
    );
    if (receipt.confidence !== null)
      lines.push(`✨ Розпізнано AI · впевненість ${String(Math.round(receipt.confidence * 100))}%`);
    const date = r.date ?? receipt.purchasedOn ?? ctx.today;
    lines.push(`Дата: ${T.dateText(date, ctx.today)}`);
    lines.push(`Рахунок: ${T.accountLabel(accounts.find((a) => a.id === d.payload.accountId))}`);
    lines.push('');
    if (total !== null) {
      const groups = receiptGroups(total, items);
      let shown = 0;
      for (const g of groups) {
        const cat = categories.find((c) => c.id === g.categoryId);
        lines.push(
          `${T.categoryLabel(cat, categories)} — ${T.money(money(g.amountMinor, currency))}`,
        );
        for (const it of g.items) {
          if (shown >= MAX_ITEM_LINES) continue;
          shown++;
          lines.push(
            `   • ${it.name}${it.quantity && it.quantity !== '1' ? ` ×${it.quantity.replace('.', ',')}` : ''} — ${T.money(money(it.amountMinor, currency))}${it.needsReview ? ' ⚠️' : ''}${it.edited ? ' ✏️' : ''}`,
          );
        }
      }
      if (items.length > shown) lines.push(`   … ще ${String(items.length - shown)} позицій`);
    }
    const review = receipt.review.filter(
      (f) => !(f === 'total' && r.total !== null) && !(f === 'date' && r.date !== null),
    );
    if (review.length > 0) {
      const names: Record<string, string> = {
        merchant: 'магазин',
        date: 'дату',
        total: 'суму',
        items: 'позиції з ⚠️',
      };
      lines.push('', `⚠️ Потребує уточнення: ${review.map((f) => names[f] ?? f).join(', ')}`);
    }
    for (const s of r.similar.slice(0, 2)) {
      lines.push(
        '',
        `⚠️ Схожий чек уже є: ${[s.merchant, s.date ? T.dateText(s.date, ctx.today) : null, s.total ? T.money(money(BigInt(s.total), currency)) : null].filter(Boolean).join(', ')}${s.match === 'image' ? ' (те саме фото)' : ''}. Зберегти все одно?`,
      );
    }
    const mismatch = mismatchText(receipt, r);
    if (mismatch) lines.push('', mismatch);
    const acc = accounts.find((a) => a.id === d.payload.accountId);
    if (acc && acc.currency !== currency)
      lines.push(
        '',
        `⛔ Чек у ${currency}, а рахунок у ${acc.currency} — виберіть рахунок у ${currency}.`,
      );
    return lines;
  }

  function mismatchText(receipt: Receipt, r: DraftReceipt): string | null {
    const total = totalOf(receipt, r);
    if (total === null) return '⛔ Невідома сума чека — вкажіть її кнопкою «💵 Сума».';
    const items = effectiveItems(receipt, r);
    if (receiptSumOk(total, items)) return null;
    const currency = receipt.total?.currency ?? 'UAH';
    const sum = total - receiptMismatch(total, items);
    return `⛔ Сума позицій ${T.money(money(sum, currency))} ≠ сума чека ${T.money(money(total, currency))}. Виправте суму чека або візьміть суму позицій.`;
  }

  async function blocked(ctx: FlowCtx, d: Draft): Promise<boolean> {
    const { r, receipt } = await load(ctx, d);
    if (mismatchText(receipt, r)) return true;
    const acc = (await ctx.accounts()).find((a) => a.id === d.payload.accountId);
    const currency = receipt.total?.currency ?? ctx.household.settings.baseCurrency;
    return acc?.currency !== currency;
  }

  async function render(
    ctx: FlowCtx,
    d: Draft,
    extra?: { text: string; keyboard: InlineButton[][] },
  ) {
    const lines = await cardLines(ctx, d);
    const id = `r:${d.id}:`;
    if (extra)
      return {
        text: `${lines.join('\n')}\n\n${extra.text}`,
        keyboard: { inline_keyboard: extra.keyboard },
      };
    const { r, receipt } = await load(ctx, d);
    const kb: InlineButton[][] = [];
    if (!(await blocked(ctx, d)))
      kb.push([btn(r.similar.length > 0 ? '✅ Зберегти все одно' : '✅ Зберегти', `${id}s`)]);
    const total = totalOf(receipt, r);
    if (
      total !== null &&
      receipt.items.length > 0 &&
      !receiptSumOk(total, effectiveItems(receipt, r))
    )
      kb.push([btn('🧮 Взяти суму позицій', `${id}st`)]);
    if (receipt.items.length > 0) kb.push([btn('✏️ Категорії позицій', `${id}p:0`)]);
    kb.push([btn('💵 Сума', `${id}ea`), btn('📅 Дата', `${id}ed`), btn('💳 Рахунок', `${id}ek`)]);
    kb.push([btn('❌ Скасувати', `${id}x`)]);
    return { text: lines.join('\n'), keyboard: { inline_keyboard: kb } };
  }

  async function show(
    ctx: FlowCtx,
    d: Draft,
    extra?: { text: string; keyboard: InlineButton[][] },
  ) {
    const card = await render(ctx, d, extra);
    if (d.messageId === null) {
      const sent = await telegram.sendMessage({
        chat_id: ctx.chatId,
        text: card.text,
        reply_markup: card.keyboard,
      });
      await ctx.session.drafts.update(d.id, { messageId: sent.message_id });
      return;
    }
    await edit(d.chatId, d.messageId, card.text, card.keyboard);
  }

  // ------------------------------------------------------------- фото → чек
  async function onPhoto(ctx: FlowCtx, message: TgMessage): Promise<void> {
    const sizes = message.photo ?? [];
    if (!deps.ai) {
      await telegram.sendMessage({ chat_id: ctx.chatId, text: T.PHOTO_NO_AI });
      return;
    }
    if (!(await deps.aiAllowed(ctx))) {
      await telegram.sendMessage({ chat_id: ctx.chatId, text: T.AI_CAPPED_PHOTO });
      return;
    }
    const limited = deps.aiRate ? await deps.aiRate(ctx) : null;
    if (limited) {
      await telegram.sendMessage({
        chat_id: ctx.chatId,
        text: T.aiRateLimitedText(limited.retryAfterSec),
      });
      return;
    }
    const accounts = await ctx.accounts();
    if (accounts.length === 0) {
      await telegram.sendMessage({
        chat_id: ctx.chatId,
        text: 'Спершу додайте рахунок у web-застосунку Crabs.',
      });
      return;
    }
    // найбільший розмір, що влазить у ліміт (Telegram дає кілька розмірів фото)
    const pick = [...sizes].reverse().find((s) => (s.file_size ?? 0) <= MAX_RECEIPT_BYTES);
    if (!pick) {
      await telegram.sendMessage({ chat_id: ctx.chatId, text: T.RECEIPT_TOO_BIG });
      return;
    }
    const placeholder = await telegram.sendMessage({
      chat_id: ctx.chatId,
      text: T.RECEIPT_PROCESSING,
    });
    const done = (text: string) => edit(ctx.chatId, placeholder.message_id, text);
    await telegram.sendChatAction({ chat_id: ctx.chatId, action: 'typing' }).catch(() => undefined);

    let image: Uint8Array;
    try {
      const file = await telegram.getFile(pick.file_id);
      image = await telegram.downloadFile(file.file_path, MAX_RECEIPT_BYTES);
    } catch (error) {
      log.error('receipt download failed', error);
      await done(T.RECEIPT_FAILED);
      return;
    }
    const receipt = await ctx.services.receipts.start({
      householdId: ctx.household.id,
      image,
      mimeType: 'image/jpeg', // Telegram перекодовує фото в JPEG
      source: 'telegram',
    });
    const parsed = await parseReceiptWithAiCached(
      { data: image, mimeType: 'image/jpeg', hash: receipt.imageHash },
      {
        today: ctx.today,
        baseCurrency: ctx.household.settings.baseCurrency,
        categories: await ctx.categories(),
        rules: await ctx.services.categories.rules(ctx.household.id),
      },
      {
        provider: deps.ai,
        onSecurity: onAiInjection(log),
        store: ctx.session.parseCache,
        userId: ctx.session.userId,
        householdId: ctx.household.id,
        model: deps.visionModel ?? OPENROUTER_DEFAULT_VISION_MODEL,
      },
    );
    const callIds =
      parsed.calls.length > 0
        ? await ctx.session.llmCalls.record(ctx.household.id, parsed.calls)
        : [];
    if (!parsed.ok) {
      await ctx.services.receipts.saveParse(receipt.id, {
        status: 'failed',
        merchant: null,
        totalMinor: null,
        currency: null,
        purchasedOn: null,
        fiscalNumber: null,
        confidence: null,
        review: [],
        ocrPayload: { error: parsed.reason },
        items: [],
      });
      await ctx.services.receipts.discard(receipt.id).catch((e: unknown) => {
        log.error('receipt discard failed', e);
      });
      if (callIds.length > 0)
        await ctx.session.llmCalls.resolve(callIds, { accepted: false, corrected: false });
      await done(parsed.reason === 'not_receipt' ? T.RECEIPT_NOT_RECEIPT : T.RECEIPT_FAILED);
      return;
    }
    const p = parsed.receipt;
    const saved = await ctx.services.receipts.saveParse(receipt.id, {
      status: 'parsed',
      merchant: p.merchant,
      totalMinor: p.totalMinor,
      currency: p.currency,
      purchasedOn: p.purchasedOn,
      fiscalNumber: p.fiscalNumber,
      confidence: p.confidence,
      review: p.review,
      ocrPayload: {
        merchant: p.merchant,
        total: String(p.totalMinor),
        items: p.items.map((i) => ({
          name: i.name,
          amount: String(i.amountMinor),
          source: i.categorySource,
        })),
      },
      items: p.items.map((i) => ({
        name: i.name,
        quantity: i.quantity,
        amountMinor: i.amountMinor,
        categoryId: i.categoryId,
        categorySource: i.categorySource,
        needsReview: i.needsReview,
      })),
    });
    const similar = await ctx.services.receipts.similar(saved.id);
    const settings = await ctx.services.households.settings(ctx.household.id);
    const account =
      accounts.find((a) => a.id === settings.defaultAccountId && a.currency === p.currency) ??
      accounts.find((a) => a.currency === p.currency) ??
      accounts.find((a) => a.id === settings.defaultAccountId) ??
      accounts[0];
    const payload: DraftPayload = {
      type: 'expense',
      amount: null,
      amountOptions: null,
      amountInput: null,
      currency: p.currency,
      accountId: account?.id ?? null,
      categoryId: null,
      fromAccountId: null,
      toAccountId: null,
      localDate: null,
      occurredAt: new Date(message.date * 1000).toISOString(),
      note: null,
      raw: '📷 чек',
      fxRate: null,
      receipt: {
        receiptId: saved.id,
        edits: {},
        total: null,
        date: null,
        callIds,
        similar: similar.map((s) => ({
          merchant: s.merchant,
          total: s.total ? String(s.total.amount) : null,
          date: s.purchasedOn,
          match: s.match,
        })),
      },
    };
    const draft = await ctx.session.drafts.create({
      householdId: ctx.household.id,
      chatId: ctx.chatId,
      kind: 'receipt',
      payload,
    });
    const next = await ctx.session.drafts.update(draft.id, { messageId: placeholder.message_id });
    await show(ctx, next);
  }

  // ------------------------------------------------------------- кнопки
  async function onButton(ctx: FlowCtx, data: string): Promise<string | undefined> {
    const [, draftId = '', op = '', arg = '', arg2 = ''] = data.split(':');
    const d = await ctx.session.drafts.get(draftId);
    if (!d?.payload.receipt) return 'Чернетку не знайдено.';
    if (d.status !== 'pending')
      return d.status === 'saved' ? 'Вже збережено.' : 'Чернетку скасовано.';
    const r = d.payload.receipt;
    const id = `r:${d.id}:`;
    const patch = async (next: Partial<DraftReceipt>, payload: Partial<DraftPayload> = {}) => {
      const updated = await ctx.session.drafts.update(d.id, {
        payload: { ...d.payload, ...payload, receipt: { ...r, ...next } },
        awaiting: null,
      });
      await show(ctx, updated);
      return updated;
    };
    switch (op) {
      case 's':
        await save(ctx, d);
        return undefined;
      case 'x':
        await cancel(ctx, d);
        return 'Скасовано';
      case 'b':
        await patch({});
        return undefined;
      case 'st': {
        const { receipt } = await load(ctx, d);
        const sum = receipt.items.reduce((s, i) => s + i.amount.amount, 0n);
        if (sum > 0n) await patch({ total: String(sum) });
        return undefined;
      }
      case 'ea': {
        const next = await ctx.session.drafts.update(d.id, { awaiting: 'amount' });
        await show(ctx, next, {
          text: '✍️ Надішліть суму чека (як «ДО СПЛАТИ»), наприклад 245,50.',
          keyboard: [[btn('← Назад', `${id}b`)]],
        });
        return undefined;
      }
      case 'ed': {
        const next = await ctx.session.drafts.update(d.id, { awaiting: 'date' });
        await show(ctx, next, {
          text: '📅 Виберіть дату або надішліть її як 21.11.',
          keyboard: [
            [
              btn('Сьогодні', `${id}dt:0`),
              btn('Вчора', `${id}dt:1`),
              btn('Позавчора', `${id}dt:2`),
            ],
            [btn('← Назад', `${id}b`)],
          ],
        });
        return undefined;
      }
      case 'dt':
        await patch({ date: addDays(ctx.today, -Number(arg)) });
        return undefined;
      case 'ek': {
        const accounts = await ctx.accounts();
        await show(ctx, d, {
          text: '💳 Виберіть рахунок:',
          keyboard: [
            ...rows(
              accounts.map((a) => btn(T.accountLabel(a), `${id}k:${a.id}`)),
              2,
            ),
            [btn('← Назад', `${id}b`)],
          ],
        });
        return undefined;
      }
      case 'k':
        await patch({}, { accountId: arg });
        return undefined;
      case 'p': {
        const { receipt } = await load(ctx, d);
        const categories = await ctx.categories();
        const items = effectiveItems(receipt, r);
        const page = Math.max(0, Number(arg) || 0);
        const slice = items.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE);
        const buttons = slice.map((i) =>
          btn(
            `${String(i.position)}. ${i.name.slice(0, 22)} · ${shortCategory(categories, i.categoryId)}`,
            `${id}i:${String(i.position)}`,
          ),
        );
        const nav: InlineButton[] = [];
        if (page > 0) nav.push(btn('‹', `${id}p:${String(page - 1)}`));
        if ((page + 1) * ITEMS_PER_PAGE < items.length)
          nav.push(btn('›', `${id}p:${String(page + 1)}`));
        await show(ctx, d, {
          text: '✏️ Виберіть позицію, щоб змінити її категорію:',
          keyboard: [
            ...buttons.map((b) => [b]),
            ...(nav.length ? [nav] : []),
            [btn('← Готово', `${id}b`)],
          ],
        });
        return undefined;
      }
      case 'i':
      case 'ip': {
        const { receipt } = await load(ctx, d);
        const item = receipt.items.find((x) => String(x.position) === arg);
        if (!item) return undefined;
        const categories = (await ctx.categories()).filter((c) => c.kind === 'expense');
        const parent = op === 'ip' ? categories.find((c) => c.id === arg2) : undefined;
        const list = categories.filter((c) => c.parentId === (parent?.id ?? null));
        const buttons = list.map((c) => {
          const hasChildren = categories.some((x) => x.parentId === c.id);
          return btn(
            `${c.icon ? `${c.icon} ` : ''}${c.name}${hasChildren ? ' ›' : ''}`,
            `${id}${hasChildren ? 'ip' : 'ic'}:${arg}:${c.id}`,
          );
        });
        const tail = parent
          ? [
              btn(`Уся «${parent.name}»`, `${id}ic:${arg}:${parent.id}`),
              btn('← Назад', `${id}i:${arg}`),
            ]
          : [btn('Без категорії', `${id}ic:${arg}:-`), btn('← Назад', `${id}p:0`)];
        await show(ctx, d, {
          text: `🏷 Категорія для «${item.name}»:`,
          keyboard: [...rows(buttons, 2), tail],
        });
        return undefined;
      }
      case 'ic': {
        const updated = await ctx.session.drafts.update(d.id, {
          payload: {
            ...d.payload,
            receipt: { ...r, edits: { ...r.edits, [arg]: arg2 === '-' ? null : arg2 } },
          },
          awaiting: null,
        });
        return onButton(
          ctx,
          `r:${updated.id}:p:${String(Math.floor((Number(arg) - 1) / ITEMS_PER_PAGE))}`,
        );
      }
      default:
        return undefined;
    }
  }

  function shortCategory(categories: readonly Category[], id: string | null): string {
    const c = categories.find((x) => x.id === id);
    return c ? `${c.icon ? `${c.icon} ` : ''}${c.name}` : 'без категорії';
  }

  /** true — текст оброблено як відповідь на запит картки чека. */
  async function onText(ctx: FlowCtx, d: Draft, text: string): Promise<boolean> {
    const r = d.payload.receipt;
    if (!r) return false;
    const { receipt } = await load(ctx, d);
    const currency = receipt.total?.currency ?? ctx.household.settings.baseCurrency;
    if (d.awaiting === 'amount') {
      const value = totalFromText(text, currency, receipt);
      if (value === null || value <= 0n) {
        await telegram.sendMessage({ chat_id: ctx.chatId, text: T.BAD_AMOUNT });
        return true;
      }
      const next = await ctx.session.drafts.update(d.id, {
        payload: { ...d.payload, receipt: { ...r, total: String(value) } },
        awaiting: null,
      });
      await show(ctx, next);
      return true;
    }
    if (d.awaiting === 'date') {
      const m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?$/.exec(text.trim());
      if (!m) {
        await telegram.sendMessage({
          chat_id: ctx.chatId,
          text: 'Не розібрав дату. Приклад: 21.11 або 21.11.2026.',
        });
        return true;
      }
      const year = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : ctx.today.slice(0, 4);
      const date =
        `${year}-${(m[2] ?? '').padStart(2, '0')}-${(m[1] ?? '').padStart(2, '0')}` as LocalDate;
      const next = await ctx.session.drafts.update(d.id, {
        payload: {
          ...d.payload,
          receipt: { ...r, date: date > ctx.today ? addDays(date, -365) : date },
        },
        awaiting: null,
      });
      await show(ctx, next);
      return true;
    }
    return false;
  }

  /** «245,50» → мінімальні одиниці; для «1,250» беремо варіант, ближчий до суми позицій. */
  function totalFromText(text: string, currency: CurrencyCode, receipt: Receipt): bigint | null {
    const parsed = parseAmountText(text, currency);
    if (!parsed) return null;
    const toMinor = (v: string) => parseMoney(v, { defaultCurrency: currency }).amount;
    if (parsed.kind === 'exact') return toMinor(parsed.value);
    const sum = receipt.items.reduce((acc, i) => acc + i.amount.amount, 0n);
    const [a, b] = parsed.options.map(toMinor) as [bigint, bigint];
    const dist = (x: bigint) => (x > sum ? x - sum : sum - x);
    return dist(a) <= dist(b) ? a : b;
  }

  // ------------------------------------------------------------- зберегти / скасувати
  async function save(ctx: FlowCtx, d: Draft): Promise<void> {
    const { r, receipt } = await load(ctx, d);
    if (await blocked(ctx, d)) {
      await show(ctx, d);
      return;
    }
    const currency = receipt.total?.currency ?? ctx.household.settings.baseCurrency;
    const total = totalOf(receipt, r);
    const items = effectiveItems(receipt, r);
    let created;
    try {
      created = await ctx.services.receipts.confirm({
        receiptId: receipt.id,
        accountId: d.payload.accountId ?? '',
        items: items.filter((i) => i.edited).map((i) => ({ id: i.id, categoryId: i.categoryId })),
        total: r.total !== null && total !== null ? money(total, currency) : null,
        purchasedOn: r.date,
      });
    } catch (error) {
      if (error instanceof DomainError) {
        log.error('receipt confirm failed', error);
        await show(ctx, d, {
          text: `⚠️ Не вдалося зберегти: ${error instanceof ValidationError ? 'перевірте суму, категорії й рахунок' : error.message}`,
          keyboard: [[btn('← Назад', `r:${d.id}:b`), btn('❌ Скасувати', `r:${d.id}:x`)]],
        });
        return;
      }
      throw error;
    }
    const saved = await ctx.session.drafts.update(d.id, {
      status: 'saved',
      awaiting: null,
      resultId: receipt.id,
    });
    const learned = await learn(ctx, receipt, items).catch((error: unknown) => {
      log.error('learn rule failed', error);
      return [] as string[];
    });
    if (r.callIds.length > 0)
      await ctx.session.llmCalls
        .resolve(r.callIds, {
          accepted: true,
          corrected: items.some((i) => i.edited) || r.total !== null || r.date !== null,
        })
        .catch((e: unknown) => {
          log.error('llm_calls update failed', e);
        });
    const first = created[0];
    const warning = first
      ? await deps.budgetWarning(
          ctx,
          first.localDate,
          created.map((t) => t.categoryId),
        )
      : null;
    const warnings = warning ? [warning] : [];
    const lines = (await cardLines(ctx, saved)).filter(
      (l) => !l.startsWith('⚠️ Схожий') && !l.startsWith('⚠️ Потребує'),
    );
    if (saved.messageId !== null)
      await edit(
        saved.chatId,
        saved.messageId,
        [
          `✅ Чек збережено: ${String(created.length)} ${created.length === 1 ? 'запис' : created.length < 5 ? 'записи' : 'записів'}`,
          ...lines,
          ...(learned.length > 0 ? ['', ...learned] : []),
          ...(warnings.length > 0 ? ['', ...warnings] : []),
          '',
          '/undo — скасувати весь чек',
        ]
          .join('\n')
          .replace(/\n{3,}/g, '\n\n'),
      );
    await deps.afterSave();
  }

  /** Виправлені категорії позицій → особисті правила (до 5 на чек). */
  async function learn(
    ctx: FlowCtx,
    receipt: Receipt,
    items: readonly (ReceiptItem & { edited: boolean })[],
  ): Promise<string[]> {
    const categories = await ctx.categories();
    const out: string[] = [];
    for (const it of items.filter((i) => i.edited && i.categoryId).slice(0, 5)) {
      const subject = ruleSubject({ merchant: null, note: null, raw: it.name });
      if (!subject || !it.categoryId) continue;
      const rule = await ctx.services.categories.learnRule(
        receipt.householdId,
        subject,
        it.categoryId,
      );
      out.push(
        `🧠 Запамʼятав: «${rule.pattern}» → ${T.categoryLabel(
          categories.find((c) => c.id === it.categoryId),
          categories,
        )}`,
      );
    }
    return out;
  }

  async function cancel(ctx: FlowCtx, d: Draft): Promise<void> {
    const r = d.payload.receipt;
    await ctx.session.drafts.update(d.id, { status: 'cancelled', awaiting: null });
    if (!r) return;
    const lines = await cardLines(ctx, d).catch(() => [] as string[]);
    await ctx.services.receipts.discard(r.receiptId).catch((error: unknown) => {
      log.error('receipt discard failed', error);
    });
    if (r.callIds.length > 0)
      await ctx.session.llmCalls
        .resolve(r.callIds, { accepted: false, corrected: false })
        .catch(() => undefined);
    if (d.messageId !== null)
      await edit(
        d.chatId,
        d.messageId,
        [...lines.slice(0, 1), '', '❌ Чек скасовано, нічого не збережено, фото видалено.'].join(
          '\n',
        ),
      );
  }

  return { onPhoto, onButton, onText, show, cancel };
}

export type ReceiptFlow = ReturnType<typeof createReceiptFlow>;
