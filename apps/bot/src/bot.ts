import {
  type Account,
  type Category,
  type CurrencyCode,
  DomainError,
  type FinanceServices,
  FxRateMissingError,
  type Household,
  type InstantInput,
  type LocalDate,
  NotFoundError,
  type ParsedEntry,
  UndoConflictError,
  UndoExpiredError,
  ValidationError,
  addDays,
  displayRate,
  householdMonthOf,
  invertRate,
  localDateOf,
  now,
  parseAmountText,
  parseEntryText,
  rateUnit,
  relativeDayOffset,
  today as todayIn,
} from '@crab/core';
import type { BotBackend, BotSession } from './backend.js';
import type { Draft, DraftPayload } from './drafts.js';
import type {
  InlineButton,
  InlineKeyboard,
  TelegramApi,
  TgCallbackQuery,
  TgMessage,
  TgUpdate,
  TgUser,
} from './telegram.js';
import * as T from './texts.js';

export interface BotDeps {
  readonly telegram: TelegramApi;
  readonly backend: BotBackend;
  readonly logger?: { error(message: string, error: unknown): void };
  /** Годинник для «сьогодні» (тести). */
  readonly clock?: () => InstantInput;
}

/** Контекст одного апдейту від привʼязаного користувача. */
interface Ctx {
  readonly chatId: number;
  readonly session: BotSession;
  readonly services: FinanceServices;
  readonly household: Household;
  readonly today: LocalDate;
  accounts(): Promise<Account[]>;
  categories(): Promise<Category[]>;
}

const btn = (text: string, data: string): InlineButton => ({ text, callback_data: data });
const rows = <X>(items: readonly X[], size: number): X[][] => {
  const out: X[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const DATE_RE = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?$/;
const RATE_RE = /^\d+(?:[.,]\d{1,10})?$/;

export function createBot(deps: BotDeps) {
  const { telegram, backend } = deps;
  const log = deps.logger ?? {
    error: (m: string, e: unknown) => {
      console.error(m, e);
    },
  };

  async function send(chatId: number, text: string, keyboard?: InlineKeyboard) {
    return telegram.sendMessage({
      chat_id: chatId,
      text,
      ...(keyboard ? { reply_markup: keyboard } : {}),
    });
  }

  async function reply(chatId: number, text: string, keyboard?: InlineKeyboard): Promise<void> {
    await send(chatId, text, keyboard);
  }

  async function contextFor(
    user: TgUser,
    chatId: number,
  ): Promise<Ctx | 'unlinked' | 'no_household'> {
    const userId = await backend.resolveUser(user.id);
    if (!userId) return 'unlinked';
    const session = await backend.session(userId);
    const household = await session.services.households.current();
    if (!household) return 'no_household';
    let accounts: Promise<Account[]> | null = null;
    let categories: Promise<Category[]> | null = null;
    return {
      chatId,
      session,
      services: session.services,
      household,
      today: todayIn(household.settings.timeZone, (deps.clock ?? now)()),
      accounts: () =>
        (accounts ??= session.services.accounts
          .list(household.id)
          .then((l) => l.filter((a) => !a.archived && a.isActive))),
      categories: () =>
        (categories ??= session.services.categories
          .list(household.id)
          .then((l) => l.filter((c) => !c.archived))),
    };
  }

  // ---------------------------------------------------------------- апдейти
  async function handleUpdate(update: TgUpdate): Promise<void> {
    if (!(await backend.claimUpdate(update.update_id))) return; // повторна доставка
    const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
    try {
      if (update.message) await onMessage(update.message);
      else if (update.callback_query) await onCallback(update.callback_query);
    } catch (error) {
      log.error(`update ${String(update.update_id)} failed`, error);
      await backend.releaseUpdate(update.update_id).catch(() => undefined);
      if (chatId !== undefined) {
        await send(
          chatId,
          '⚠️ Не вдалося обробити повідомлення. Спробуйте ще раз трохи згодом.',
        ).catch(() => undefined);
      }
    }
  }

  async function onMessage(message: TgMessage): Promise<void> {
    const text = message.text?.trim();
    const from = message.from;
    if (!text || !from || message.chat.type !== 'private') return;
    const chatId = message.chat.id;

    const [command = '', ...args] = text.startsWith('/') ? text.split(/\s+/) : [];
    const cmd = command.replace(/@.*$/, '').toLowerCase();
    if (cmd === '/start' && args[0]) {
      try {
        await backend.consumeLinkToken(args[0], from.id, from.username ?? null);
      } catch (error) {
        if (error instanceof NotFoundError) return reply(chatId, T.LINK_INVALID);
        throw error;
      }
      await send(chatId, `✅ Telegram привʼязано до Crab.\n\n${T.HELP}`);
      return;
    }

    const ctx = await contextFor(from, chatId);
    if (ctx === 'unlinked') return reply(chatId, T.NOT_LINKED);
    if (ctx === 'no_household') return reply(chatId, T.NO_HOUSEHOLD);

    switch (cmd) {
      case '':
        return onText(ctx, text, message);
      case '/start':
      case '/help':
        return reply(chatId, T.HELP);
      case '/today':
        return cmdToday(ctx);
      case '/month':
        return cmdMonth(ctx);
      case '/undo':
        return cmdUndo(ctx);
      case '/account':
        return cmdAccount(ctx);
      case '/household':
        return cmdHousehold(ctx);
      case '/cancel': {
        const cancelled = await ctx.session.drafts.cancelPending(chatId);
        for (const d of cancelled) await closeCard(d, '❌ Скасовано.');
        return reply(
          chatId,
          cancelled.length > 0 ? 'Чернетку скасовано.' : 'Немає незбережених чернеток.',
        );
      }
      default:
        return reply(chatId, `Невідома команда. ${T.HELP}`);
    }
  }

  // ---------------------------------------------------------------- текст → чернетка
  async function onText(ctx: Ctx, text: string, message: TgMessage): Promise<void> {
    const waiting = await ctx.session.drafts.findAwaiting(ctx.chatId);
    if (waiting) {
      if (await answerAwaiting(ctx, waiting, text)) return;
      // це новий запис — попередня чернетка лишається з кнопками, але більше не чекає тексту
      await showCard(ctx, await ctx.session.drafts.update(waiting.id, { awaiting: null }));
    }

    const accounts = await ctx.accounts();
    const parsed = parseEntryText(text, {
      accounts,
      categories: await ctx.categories(),
      today: ctx.today,
    });
    if (parsed.kind === 'error') {
      return reply(ctx.chatId, parsed.reason === 'no_amount' ? T.NO_AMOUNT : T.BAD_AMOUNT);
    }
    if (accounts.length === 0)
      return reply(ctx.chatId, 'Спершу додайте рахунок у web-застосунку Crab.');
    const settings = await ctx.services.households.settings(ctx.household.id);
    const payload = payloadFrom(
      parsed,
      accounts,
      settings.defaultAccountId,
      new Date(message.date * 1000).toISOString(),
    );
    const draft = await ctx.session.drafts.create({
      householdId: ctx.household.id,
      chatId: ctx.chatId,
      kind: parsed.kind,
      payload,
    });
    const card = await renderCard(ctx, draft);
    const sent = await send(ctx.chatId, card.text, card.keyboard);
    await ctx.session.drafts.update(draft.id, { messageId: sent.message_id });
  }

  function payloadFrom(
    p: Exclude<ParsedEntry, { kind: 'error' }>,
    accounts: readonly Account[],
    defaultAccountId: string | null,
    occurredAt: string,
  ): DraftPayload {
    const fallback = accounts.find((a) => a.id === defaultAccountId) ?? accounts[0] ?? null;
    const amount = p.amount.kind === 'exact' ? p.amount.value : null;
    const base = {
      amount,
      amountOptions: p.amount.kind === 'ambiguous' ? [...p.amount.options] : null,
      amountInput: p.amount.kind === 'ambiguous' ? p.amount.input : null,
      currency: p.currency,
      localDate: p.localDate,
      occurredAt,
      note: p.note,
      raw: p.raw,
      fxRate: null,
    };
    if (p.kind === 'transfer') {
      const from =
        p.fromAccountId ?? (fallback && fallback.id !== p.toAccountId ? fallback.id : null);
      return {
        ...base,
        type: 'expense',
        accountId: null,
        categoryId: null,
        fromAccountId: from,
        toAccountId: p.toAccountId,
      };
    }
    let accountId = p.accountId;
    if (!accountId && p.currency && fallback && fallback.currency !== p.currency) {
      accountId = accounts.find((a) => a.currency === p.currency)?.id ?? null;
    }
    accountId ??= fallback?.id ?? null;
    return {
      ...base,
      type: p.type,
      accountId,
      categoryId: p.categoryId,
      fromAccountId: null,
      toAccountId: null,
    };
  }

  /** Чого бракує для збереження (null — можна зберігати). */
  function missing(d: Draft, accounts: readonly Account[]): string | null {
    const p = d.payload;
    if (p.amountOptions) return null; // окремий рядок із вибором
    if (!p.amount) return 'вкажіть суму';
    if (d.kind === 'transaction') {
      const acc = accounts.find((a) => a.id === p.accountId);
      if (!acc) return 'виберіть рахунок';
      if (p.currency && p.currency !== acc.currency) {
        return `сума в ${p.currency}, а рахунок у ${acc.currency} — виберіть рахунок у ${p.currency}`;
      }
      return null;
    }
    if (!p.fromAccountId) return 'виберіть рахунок, з якого переказ';
    if (!p.toAccountId) return 'виберіть рахунок, на який переказ';
    if (p.fromAccountId === p.toAccountId) return 'рахунки переказу мають відрізнятися';
    const from = accounts.find((a) => a.id === p.fromAccountId);
    if (p.currency && from && p.currency !== from.currency) {
      return `сума в ${p.currency}, а рахунок списання у ${from.currency}`;
    }
    return null;
  }

  function currencyOf(d: Draft, accounts: readonly Account[], base: CurrencyCode): CurrencyCode {
    const id = d.kind === 'transaction' ? d.payload.accountId : d.payload.fromAccountId;
    return accounts.find((a) => a.id === id)?.currency ?? d.payload.currency ?? base;
  }

  async function cardLines(ctx: Ctx, d: Draft): Promise<string[]> {
    const accounts = await ctx.accounts();
    const p = d.payload;
    const cur = currencyOf(d, accounts, ctx.household.settings.baseCurrency);
    const amount = p.amount ? T.amountText(p.amount, cur) : '—';
    const date = p.localDate ?? localDateOf(p.occurredAt, ctx.household.settings.timeZone);
    const lines: string[] = [];
    if (d.kind === 'transfer') {
      lines.push(`🔁 Переказ · ${amount}`);
      lines.push(`З рахунку: ${T.accountLabel(accounts.find((a) => a.id === p.fromAccountId))}`);
      lines.push(`На рахунок: ${T.accountLabel(accounts.find((a) => a.id === p.toAccountId))}`);
    } else {
      const categories = await ctx.categories();
      lines.push(`${p.type === 'income' ? '💰 Дохід' : '🧾 Витрата'} · ${amount}`);
      lines.push(
        `Категорія: ${T.categoryLabel(
          categories.find((c) => c.id === p.categoryId),
          categories,
        )}`,
      );
      lines.push(`Рахунок: ${T.accountLabel(accounts.find((a) => a.id === p.accountId))}`);
    }
    lines.push(`Дата: ${T.dateText(date, ctx.today)}`);
    if (p.note) lines.push(`Нотатка: ${p.note}`);
    if (p.fxRate) {
      const base = ctx.household.settings.baseCurrency;
      const to =
        d.kind === 'transaction'
          ? base
          : (accounts.find((a) => a.id === p.toAccountId)?.currency ?? base);
      const shown =
        d.kind === 'transaction'
          ? { value: p.fxRate, unit: cur, quote: base }
          : displayRate(p.fxRate, cur, to, base);
      lines.push(
        `Курс: ${String(Number(Number(shown.value).toFixed(4))).replace('.', ',')} ${shown.quote} за 1 ${shown.unit}`,
      );
    }
    return lines;
  }

  async function renderCard(
    ctx: Ctx,
    d: Draft,
    view: 'main' | 'edit' = 'main',
  ): Promise<{ text: string; keyboard: InlineKeyboard }> {
    const accounts = await ctx.accounts();
    const lines = await cardLines(ctx, d);
    const id = `d:${d.id}:`;
    const p = d.payload;
    if (p.amountOptions) {
      const cur = currencyOf(d, accounts, ctx.household.settings.baseCurrency);
      const [a = '', b = ''] = p.amountOptions;
      lines.push(
        '',
        `❓ Сума «${p.amountInput ?? ''}» неоднозначна: ${T.amountText(a, cur)} чи ${T.amountText(b, cur)}?`,
      );
      return {
        text: lines.join('\n'),
        keyboard: {
          inline_keyboard: [
            [btn(T.amountText(a, cur), `${id}am:0`), btn(T.amountText(b, cur), `${id}am:1`)],
            [btn('❌ Скасувати', `${id}x`)],
          ],
        },
      };
    }
    if (view === 'edit') {
      const kb: InlineButton[][] =
        d.kind === 'transaction'
          ? [
              [btn('💵 Сума', `${id}ea`), btn('🏷 Категорія', `${id}ec`)],
              [btn('💳 Рахунок', `${id}ek`), btn('📅 Дата', `${id}ed`)],
              [
                btn(p.type === 'income' ? '🔄 Це витрата' : '🔄 Це дохід', `${id}tt`),
                btn('📝 Нотатка', `${id}en`),
              ],
              [btn('← Назад', `${id}b`)],
            ]
          : [
              [btn('💵 Сума', `${id}ea`), btn('📅 Дата', `${id}ed`)],
              [btn('З рахунку', `${id}ef`), btn('На рахунок', `${id}et`)],
              [btn('📝 Нотатка', `${id}en`), btn('← Назад', `${id}b`)],
            ];
      return { text: [...lines, '', 'Що змінити?'].join('\n'), keyboard: { inline_keyboard: kb } };
    }
    const problem = missing(d, accounts);
    if (problem) lines.push('', `⚠️ Щоб зберегти, ${problem}.`);
    const first = problem
      ? [btn('✏️ Змінити', `${id}e`)]
      : [btn('✅ Зберегти', `${id}s`), btn('✏️ Змінити', `${id}e`)];
    return {
      text: lines.join('\n'),
      keyboard: { inline_keyboard: [first, [btn('❌ Скасувати', `${id}x`)]] },
    };
  }

  async function showCard(
    ctx: Ctx,
    d: Draft,
    view: 'main' | 'edit' = 'main',
    extra?: { text: string; keyboard: InlineButton[][] },
  ) {
    const card = await renderCard(ctx, d, view);
    const text = extra ? `${(await cardLines(ctx, d)).join('\n')}\n\n${extra.text}` : card.text;
    const keyboard = extra ? { inline_keyboard: extra.keyboard } : card.keyboard;
    if (d.messageId === null) {
      const sent = await send(ctx.chatId, text, keyboard);
      await ctx.session.drafts.update(d.id, { messageId: sent.message_id });
      return;
    }
    await telegram.editMessageText({
      chat_id: d.chatId,
      message_id: d.messageId,
      text,
      reply_markup: keyboard,
    });
  }

  async function closeCard(d: Draft, text: string) {
    if (d.messageId === null) return;
    await telegram.editMessageText({
      chat_id: d.chatId,
      message_id: d.messageId,
      text,
      reply_markup: { inline_keyboard: [] },
    });
  }

  // ---------------------------------------------------------------- текстові відповіді
  /** true — текст оброблено як відповідь на запит чернетки. */
  async function answerAwaiting(ctx: Ctx, d: Draft, text: string): Promise<boolean> {
    const p = { ...d.payload };
    const accounts = await ctx.accounts();
    switch (d.awaiting) {
      case 'amount': {
        const parsed = parseAmountText(
          text,
          currencyOf(d, accounts, ctx.household.settings.baseCurrency),
        );
        if (!parsed) return false; // схоже на новий запис — обробимо як новий
        if (parsed.kind === 'exact') {
          p.amount = parsed.value;
          p.amountOptions = null;
          p.amountInput = null;
        } else {
          p.amountOptions = [...parsed.options];
          p.amountInput = parsed.input;
        }
        break;
      }
      case 'date': {
        const date = parseDate(text.toLowerCase(), ctx.today);
        if (!date) {
          await send(ctx.chatId, 'Не розібрав дату. Приклади: вчора, 21.11, 21.11.2026.');
          return true;
        }
        p.localDate = date;
        break;
      }
      case 'note':
        p.note = text.slice(0, 500);
        break;
      case 'rate': {
        const value = text.trim().replace(',', '.');
        if (!RATE_RE.test(value) || Number(value) <= 0) {
          // схоже на новий запис («кава 65») — чернетка лишається чекати курс, текст обробимо окремо
          if (
            !RATE_RE.test(value) &&
            parseEntryText(text, { accounts, categories: [], today: ctx.today }).kind !== 'error'
          ) {
            return false;
          }
          await send(ctx.chatId, 'Курс — це додатне число, наприклад 41,25.');
          return true;
        }
        p.fxRate = rateForDraft(d, accounts, value, ctx.household.settings.baseCurrency);
        const updated = await ctx.session.drafts.update(d.id, { payload: p, awaiting: null });
        await save(ctx, updated);
        return true;
      }
      case null:
        return false;
    }
    const updated = await ctx.session.drafts.update(d.id, { payload: p, awaiting: null });
    await showCard(ctx, updated);
    return true;
  }

  /** Користувач вводить курс «по-людськи» (грн за 1 USD); у БД — як очікує ядро. */
  function rateForDraft(
    d: Draft,
    accounts: readonly Account[],
    human: string,
    base: CurrencyCode,
  ): string {
    if (d.kind === 'transaction') return human; // база за 1 одиницю валюти рахунку
    const from = accounts.find((a) => a.id === d.payload.fromAccountId)?.currency ?? base;
    const to = accounts.find((a) => a.id === d.payload.toAccountId)?.currency ?? base;
    return rateUnit(from, to, base).inverted ? invertRate(human) : human;
  }

  function rateQuestion(d: Draft, accounts: readonly Account[], base: CurrencyCode): string {
    const from =
      accounts.find(
        (a) => a.id === (d.kind === 'transaction' ? d.payload.accountId : d.payload.fromAccountId),
      )?.currency ?? base;
    const to =
      d.kind === 'transaction'
        ? base
        : (accounts.find((a) => a.id === d.payload.toAccountId)?.currency ?? base);
    const { unit, quote } = rateUnit(from, to, base);
    return `Немає курсу НБУ на цю дату. Надішліть курс: скільки ${quote} за 1 ${unit} (наприклад, 41,25).`;
  }

  // ---------------------------------------------------------------- кнопки
  async function onCallback(q: TgCallbackQuery): Promise<void> {
    const data = q.data ?? '';
    const chatId = q.message?.chat.id;
    if (chatId === undefined) {
      await telegram.answerCallbackQuery({ callback_query_id: q.id });
      return;
    }
    const ctx = await contextFor(q.from, chatId);
    if (typeof ctx === 'string') {
      await telegram.answerCallbackQuery({
        callback_query_id: q.id,
        text: 'Спершу привʼяжіть Telegram у Crab.',
      });
      return;
    }
    let notice: string | undefined;
    if (data.startsWith('acc:')) notice = await pickDefaultAccount(ctx, q, data.slice(4));
    else if (data.startsWith('hh:')) notice = await pickHousehold(ctx, q, data.slice(3));
    else if (data.startsWith('d:')) notice = await onDraftButton(ctx, data);
    await telegram.answerCallbackQuery({
      callback_query_id: q.id,
      ...(notice ? { text: notice } : {}),
    });
  }

  async function onDraftButton(ctx: Ctx, data: string): Promise<string | undefined> {
    const [, draftId = '', op = '', arg = ''] = data.split(':');
    const d = await ctx.session.drafts.get(draftId);
    if (!d) return 'Чернетку не знайдено.';
    if (d.status !== 'pending')
      return d.status === 'saved' ? 'Вже збережено.' : 'Чернетку скасовано.';
    const p = { ...d.payload };
    const update = async (patch: Partial<DraftPayload>, view: 'main' | 'edit' = 'main') => {
      const next = await ctx.session.drafts.update(d.id, {
        payload: { ...p, ...patch },
        awaiting: null,
      });
      await showCard(ctx, next, view);
    };
    const ask = async (
      awaiting: 'amount' | 'date' | 'note',
      prompt: string,
      keyboard: InlineButton[][] = [],
    ) => {
      const next = await ctx.session.drafts.update(d.id, { awaiting });
      await showCard(ctx, next, 'main', {
        text: prompt,
        keyboard: [...keyboard, [btn('← Назад', `d:${d.id}:b`)]],
      });
    };
    const accounts = await ctx.accounts();
    const accountButtons = (prefix: string) =>
      rows(
        accounts.map((a) => btn(T.accountLabel(a), `d:${d.id}:${prefix}:${a.id}`)),
        2,
      );

    switch (op) {
      case 's':
        await save(ctx, d);
        return undefined;
      case 'x': {
        await ctx.session.drafts.update(d.id, { status: 'cancelled', awaiting: null });
        await closeCard(
          d,
          `${(await cardLines(ctx, d)).join('\n')}\n\n❌ Скасовано, нічого не збережено.`,
        );
        return 'Скасовано';
      }
      case 'e':
        await update({}, 'edit');
        return undefined;
      case 'b':
        await update({});
        return undefined;
      case 'am': {
        const value = p.amountOptions?.[Number(arg)];
        if (!value) return undefined;
        await update({ amount: value, amountOptions: null, amountInput: null });
        return undefined;
      }
      case 'ea':
        await ask('amount', '✍️ Надішліть нову суму (наприклад, 65,50 або 1.5к).');
        return undefined;
      case 'en':
        await ask('note', '✍️ Надішліть нотатку.');
        return undefined;
      case 'ed':
        await ask('date', '📅 Виберіть дату або надішліть її як 21.11.', [
          [
            btn('Сьогодні', `d:${d.id}:dt:0`),
            btn('Вчора', `d:${d.id}:dt:1`),
            btn('Позавчора', `d:${d.id}:dt:2`),
          ],
        ]);
        return undefined;
      case 'dt':
        await update({ localDate: addDays(ctx.today, -Number(arg)) });
        return undefined;
      case 'tt':
        await update(
          { type: p.type === 'income' ? 'expense' : 'income', categoryId: null },
          'edit',
        );
        return undefined;
      case 'ek':
        await showCard(ctx, d, 'main', {
          text: '💳 Виберіть рахунок:',
          keyboard: [...accountButtons('k'), [btn('← Назад', `d:${d.id}:e`)]],
        });
        return undefined;
      case 'ef':
        await showCard(ctx, d, 'main', {
          text: 'З якого рахунку?',
          keyboard: [...accountButtons('f'), [btn('← Назад', `d:${d.id}:e`)]],
        });
        return undefined;
      case 'et':
        await showCard(ctx, d, 'main', {
          text: 'На який рахунок?',
          keyboard: [...accountButtons('t'), [btn('← Назад', `d:${d.id}:e`)]],
        });
        return undefined;
      case 'k':
        await update({ accountId: arg, currency: null, fxRate: null });
        return undefined;
      case 'f':
        await update({ fromAccountId: arg, currency: null, fxRate: null });
        return undefined;
      case 't':
        await update({ toAccountId: arg, fxRate: null });
        return undefined;
      case 'ec':
      case 'cp': {
        const categories = (await ctx.categories()).filter((c) => c.kind === p.type);
        const parent = op === 'cp' ? categories.find((c) => c.id === arg) : undefined;
        const list = categories.filter((c) => c.parentId === (parent?.id ?? null));
        const buttons = list.map((c) => {
          const hasChildren = categories.some((x) => x.parentId === c.id);
          return btn(
            `${c.icon ? `${c.icon} ` : ''}${c.name}${hasChildren ? ' ›' : ''}`,
            `d:${d.id}:${hasChildren ? 'cp' : 'c'}:${c.id}`,
          );
        });
        const tail = parent
          ? [
              btn(`Уся «${parent.name}»`, `d:${d.id}:c:${parent.id}`),
              btn('← Назад', `d:${d.id}:ec`),
            ]
          : [btn('Без категорії', `d:${d.id}:c:-`), btn('← Назад', `d:${d.id}:e`)];
        await showCard(ctx, d, 'main', {
          text: '🏷 Виберіть категорію:',
          keyboard: [...rows(buttons, 2), tail],
        });
        return undefined;
      }
      case 'c':
        await update({ categoryId: arg === '-' ? null : arg });
        return undefined;
      default:
        return undefined;
    }
  }

  // ---------------------------------------------------------------- збереження
  async function save(ctx: Ctx, d: Draft): Promise<void> {
    const accounts = await ctx.accounts();
    if (missing(d, accounts) !== null || d.payload.amountOptions || !d.payload.amount) {
      await showCard(ctx, d);
      return;
    }
    const p = d.payload;
    const when = p.localDate ? { localDate: p.localDate } : { occurredAt: p.occurredAt };
    const common = {
      householdId: d.householdId,
      amount: p.amount ?? '',
      note: p.note,
      source: 'telegram_text' as const,
      rawInput: p.raw,
      idempotencyKey: `tg:draft:${d.id}`,
      ...when,
      ...(p.fxRate ? { fxRate: p.fxRate } : {}),
    };
    let resultId: string;
    let budgetNote: string | null = null;
    try {
      if (d.kind === 'transaction') {
        const tx = await ctx.services.transactions.create({
          ...common,
          accountId: p.accountId ?? '',
          type: p.type,
          categoryId: p.categoryId,
        });
        resultId = tx.id;
        if (tx.type === 'expense')
          budgetNote = await budgetWarning(ctx, tx.localDate, tx.categoryId);
      } else {
        const tr = await ctx.services.transfers.create({
          ...common,
          fromAccountId: p.fromAccountId ?? '',
          toAccountId: p.toAccountId ?? '',
        });
        resultId = tr.id;
      }
    } catch (error) {
      if (error instanceof FxRateMissingError) {
        const next = await ctx.session.drafts.update(d.id, { awaiting: 'rate' });
        await showCard(ctx, next, 'main', {
          text: `💱 ${rateQuestion(d, accounts, ctx.household.settings.baseCurrency)}`,
          keyboard: [[btn('❌ Скасувати', `d:${d.id}:x`)]],
        });
        return;
      }
      if (error instanceof DomainError) {
        await showCard(ctx, d, 'main', {
          text: `⚠️ Не вдалося зберегти: ${humanError(error)}`,
          keyboard: [[btn('✏️ Змінити', `d:${d.id}:e`), btn('❌ Скасувати', `d:${d.id}:x`)]],
        });
        return;
      }
      throw error;
    }
    const saved = await ctx.session.drafts.update(d.id, {
      status: 'saved',
      awaiting: null,
      resultId,
    });
    const lines = await cardLines(ctx, saved);
    await closeCard(
      saved,
      [
        `✅ Збережено`,
        ...lines,
        ...(budgetNote ? ['', budgetNote] : []),
        '',
        '/undo — скасувати',
      ].join('\n'),
    );
  }

  async function budgetWarning(
    ctx: Ctx,
    date: LocalDate,
    categoryId: string | null,
  ): Promise<string | null> {
    const monthKey = householdMonthOf(date, ctx.household.settings.monthStartDay).key;
    const overview = await ctx.services.budgets.overview({
      householdId: ctx.household.id,
      monthKey,
    });
    const categories = await ctx.categories();
    const parentId = categories.find((c) => c.id === categoryId)?.parentId ?? null;
    const lines = [
      ...overview.categories.filter(
        (l) =>
          l.budget.categoryId !== null &&
          (l.budget.categoryId === categoryId || l.budget.categoryId === parentId),
      ),
      ...(overview.total ? [overview.total] : []),
    ].filter((l) => l.status !== 'ok');
    if (lines.length === 0) return null;
    return lines
      .map((l) => {
        const name = l.category ? `«${l.category.name}»` : 'загальний';
        return l.status === 'exceeded'
          ? `🚨 Бюджет ${name} перевищено: ${T.money(l.spent)} з ${T.money(l.limit)}.`
          : `⚠️ Бюджет ${name}: використано ${String(Math.round(l.usedPct))}% (${T.money(l.spent)} з ${T.money(l.limit)}).`;
      })
      .join('\n');
  }

  // ---------------------------------------------------------------- команди
  async function cmdToday(ctx: Ctx): Promise<void> {
    const range = { householdId: ctx.household.id, from: ctx.today, to: addDays(ctx.today, 1) };
    const [txs, trs, accounts, categories] = await Promise.all([
      ctx.services.transactions.list(range),
      ctx.services.transfers.list(range),
      ctx.accounts(),
      ctx.categories(),
    ]);
    if (txs.items.length === 0 && trs.items.length === 0) {
      return reply(ctx.chatId, 'Сьогодні записів ще немає. Напишіть, наприклад, «кава 65».');
    }
    const base = ctx.household.settings.baseCurrency;
    let expense = 0n;
    let income = 0n;
    const lines = [`📅 Сьогодні, ${T.dateText(ctx.today, ctx.today).replace('сьогодні, ', '')}`];
    for (const t of txs.items) {
      if (t.type === 'expense') expense += t.baseAmount.amount;
      else income += t.baseAmount.amount;
      const cat = categories.find((c) => c.id === t.categoryId);
      const sign = t.type === 'income' ? '+' : '−';
      const extra = [cat?.name, t.note ?? t.merchant].filter(Boolean).join(' · ');
      lines.push(`${sign}${T.money(t.amount)}${extra ? ` — ${extra}` : ''}`);
    }
    for (const tr of trs.items) {
      const from = accounts.find((a) => a.id === tr.fromAccountId)?.name ?? '?';
      const to = accounts.find((a) => a.id === tr.toAccountId)?.name ?? '?';
      lines.push(`🔁 ${T.money(tr.fromAmount)} — ${from} → ${to}`);
    }
    lines.push('', `Витрати: ${T.money({ amount: expense, currency: base })}`);
    if (income > 0n) lines.push(`Доходи: ${T.money({ amount: income, currency: base })}`);
    await send(ctx.chatId, lines.join('\n'));
  }

  async function cmdMonth(ctx: Ctx): Promise<void> {
    const hid = ctx.household.id;
    const [summary, budgets, list] = await Promise.all([
      ctx.services.transactions.summary({ householdId: hid }),
      ctx.services.budgets.overview({ householdId: hid }),
      ctx.services.transactions.list({ householdId: hid }),
    ]);
    const month = list.month;
    const title = month
      ? `📊 ${monthName(month.key)} (${T.dateText(summary.from, '' as LocalDate)} – ${T.dateText(addDays(summary.to, -1), '' as LocalDate)})`
      : '📊 Місяць';
    const lines = [
      title,
      `Доходи: ${T.money(summary.income)}`,
      `Витрати: ${T.money(summary.expense)}`,
      `Різниця: ${T.money(summary.net)}`,
    ];
    const top = summary.expenseByCategory.slice(0, 5);
    if (top.length > 0) {
      lines.push('', 'Найбільші витрати:');
      for (const c of top)
        lines.push(
          `• ${c.icon ? `${c.icon} ` : ''}${c.name ?? 'Без категорії'} — ${T.money(c.total)} (${String(Math.round(c.share * 100))}%)`,
        );
    }
    const budgetLines = [...(budgets.total ? [budgets.total] : []), ...budgets.categories];
    if (budgetLines.length > 0) {
      lines.push('', 'Бюджети:');
      for (const l of budgetLines) {
        const icon = l.status === 'exceeded' ? '🚨' : l.status === 'warning' ? '⚠️' : '✅';
        lines.push(
          `${icon} ${l.category?.name ?? 'Загальний'}: ${T.money(l.spent)} з ${T.money(l.limit)} (${String(Math.round(l.usedPct))}%)`,
        );
      }
    }
    await send(ctx.chatId, lines.join('\n'));
  }

  async function cmdUndo(ctx: Ctx): Promise<void> {
    try {
      const undone = await ctx.services.transactions.undoLastEntry(ctx.household.id);
      if (undone.kind === 'transfer') {
        const t = undone.transfer;
        const accounts = await ctx.accounts();
        const what = `переказ ${T.money(t.fromAmount)} (${accounts.find((a) => a.id === t.fromAccountId)?.name ?? '?'} → ${accounts.find((a) => a.id === t.toAccountId)?.name ?? '?'})`;
        await send(ctx.chatId, t.deletedAt ? `↩️ Скасовано: ${what}.` : `↩️ Відновлено: ${what}.`);
        return;
      }
      const t = undone.transaction;
      const what = `${t.type === 'income' ? 'дохід' : 'витрата'} ${T.money(t.amount)}${t.note ? ` (${t.note})` : ''}`;
      await send(
        ctx.chatId,
        t.deletedAt ? `↩️ Скасовано: ${what}.` : `↩️ Повернуто попередній стан: ${what}.`,
      );
    } catch (error) {
      if (error instanceof NotFoundError)
        return reply(
          ctx.chatId,
          'Немає що скасовувати: за останні 15 хвилин ви нічого не записували й не змінювали.',
        );
      if (error instanceof UndoExpiredError)
        return reply(
          ctx.chatId,
          'Останній запис старший за вікно скасування — змініть його у web-застосунку.',
        );
      if (error instanceof UndoConflictError)
        return reply(
          ctx.chatId,
          'Запис уже змінили інші — скасування неможливе. Перевірте у web-застосунку.',
        );
      throw error;
    }
  }

  async function cmdAccount(ctx: Ctx): Promise<void> {
    const [accounts, settings] = await Promise.all([
      ctx.accounts(),
      ctx.services.households.settings(ctx.household.id),
    ]);
    if (accounts.length === 0)
      return reply(ctx.chatId, 'Спершу додайте рахунок у web-застосунку Crab.');
    const current = accounts.find((a) => a.id === settings.defaultAccountId);
    const kb = rows(
      accounts.map((a) =>
        btn(`${a.id === current?.id ? '✓ ' : ''}${T.accountLabel(a)}`, `acc:${a.id}`),
      ),
      2,
    );
    await send(
      ctx.chatId,
      `💳 Рахунок за замовчуванням: ${current ? T.accountLabel(current) : 'не вибрано (беру перший)'}.\nНа нього записую, якщо в повідомленні рахунок не вказано. Виберіть:`,
      { inline_keyboard: kb },
    );
  }

  async function pickDefaultAccount(
    ctx: Ctx,
    q: TgCallbackQuery,
    accountId: string,
  ): Promise<string> {
    const accounts = await ctx.accounts();
    const acc = accounts.find((a) => a.id === accountId);
    if (!acc) return 'Рахунок не знайдено';
    await ctx.services.households.setDefaultAccount(ctx.household.id, acc.id);
    if (q.message) {
      await telegram.editMessageText({
        chat_id: ctx.chatId,
        message_id: q.message.message_id,
        text: `💳 Рахунок за замовчуванням: ${T.accountLabel(acc)}.`,
        reply_markup: { inline_keyboard: [] },
      });
    }
    return 'Збережено';
  }

  async function cmdHousehold(ctx: Ctx): Promise<void> {
    const all = (await ctx.services.households.list()).filter((h) => h.deletedAt === null);
    const kb = rows(
      all.map((h) => btn(`${h.id === ctx.household.id ? '✓ ' : ''}${h.name}`, `hh:${h.id}`)),
      1,
    );
    await send(
      ctx.chatId,
      `🏠 Поточний household: ${ctx.household.name}.${all.length > 1 ? ' Перемкнути на:' : ''}`,
      { inline_keyboard: kb },
    );
  }

  async function pickHousehold(ctx: Ctx, q: TgCallbackQuery, householdId: string): Promise<string> {
    const target = (await ctx.services.households.list()).find(
      (h) => h.id === householdId && h.deletedAt === null,
    );
    if (!target) return 'Household не знайдено';
    await ctx.services.households.switchTo(target.id);
    if (q.message) {
      await telegram.editMessageText({
        chat_id: ctx.chatId,
        message_id: q.message.message_id,
        text: `🏠 Поточний household: ${target.name}. Нові записи підуть сюди (і у web теж).`,
        reply_markup: { inline_keyboard: [] },
      });
    }
    return 'Перемкнуто';
  }

  return { handleUpdate };
}

export type Bot = ReturnType<typeof createBot>;

const MONTHS = [
  'січень',
  'лютий',
  'березень',
  'квітень',
  'травень',
  'червень',
  'липень',
  'серпень',
  'вересень',
  'жовтень',
  'листопад',
  'грудень',
];
function monthName(key: string): string {
  const [y = '', m = '1'] = key.split('-');
  const name = MONTHS[Number(m) - 1] ?? key;
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
}

function parseDate(text: string, today: LocalDate): LocalDate | null {
  const offset = relativeDayOffset(text.trim());
  if (offset !== null) return addDays(today, offset);
  const m = DATE_RE.exec(text.trim());
  if (!m) return null;
  const parsed = parseEntryText(`1 ${text.trim()}`, { accounts: [], categories: [], today });
  return parsed.kind === 'error' ? null : parsed.localDate;
}

function humanError(error: DomainError): string {
  if (error instanceof ValidationError) {
    const map: Record<string, string> = {
      'amount:invalid': 'некоректна сума',
      'amount:not_positive': 'сума має бути більшою за нуль',
      'accountId:not_found': 'рахунок не знайдено',
      'categoryId:kind_mismatch': 'категорія не підходить до типу запису',
      'fxRate:rate_conflict': 'курс не узгоджується з сумами',
    };
    return map[`${error.field}:${error.reason}`] ?? `перевірте поле «${error.field}»`;
  }
  if (error instanceof NotFoundError) return 'запис або рахунок не знайдено';
  return 'помилка даних';
}
