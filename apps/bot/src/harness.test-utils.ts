import type { InstantInput } from '@crab/core';
import { createMemoryBotBackend } from './backend.js';
import { createBot } from './bot.js';
import { type FakeMessage, type InlineKeyboard, createFakeTelegram } from './telegram.js';

export const NOW = '2026-11-24T10:00:00Z'; // 12:00 за Києвом
export const CHAT = 5550001;
export const TG_USER = 111111;

/** NBSP (розділювач тисяч і перед «грн») → звичайний пробіл, щоб тести читалися. */
export const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ');
const view = (m: FakeMessage | undefined) =>
  m ? { ...m, text: plain(m.text), keyboard: m.keyboard } : undefined;

function renderKeyboard(kb: InlineKeyboard | undefined): string {
  if (!kb || kb.inline_keyboard.length === 0) return '';
  return `\n${kb.inline_keyboard.map((row) => row.map((b) => `[ ${b.text} ]`).join(' ')).join('\n')}`;
}

/** Бот + фейковий Telegram + памʼять: діалог крок за кроком із записом стенограми. */
export async function createHarness(
  options: { fxRates?: Record<string, string>; clock?: () => InstantInput } = {},
) {
  const clock = options.clock ?? (() => NOW);
  const tg = createFakeTelegram();
  const mem = createMemoryBotBackend({ fxRates: options.fxRates ?? { 'EUR/UAH': '45' }, clock });
  const bot = createBot({
    telegram: tg,
    backend: mem.backend,
    clock,
    logger: {
      error: (_m, e) => {
        throw e;
      },
    },
  });
  const svc = mem.services;
  const hid = await svc.households.create({ name: 'Сімʼя', displayName: 'Макс' });
  const mono = await svc.accounts.create({
    householdId: hid,
    name: 'Monobank',
    type: 'card',
    currency: 'UAH',
    openingBalance: '20 000',
  });
  const cash = await svc.accounts.create({
    householdId: hid,
    name: 'Готівка',
    type: 'cash',
    currency: 'UAH',
  });
  const savings = await svc.accounts.create({
    householdId: hid,
    name: 'Накопичувальний',
    type: 'savings',
    currency: 'UAH',
  });
  const usd = await svc.accounts.create({
    householdId: hid,
    name: 'Долари',
    type: 'cash',
    currency: 'USD',
    openingBalance: '300',
  });
  const food = await svc.categories.create({ householdId: hid, name: 'Їжа', icon: '🍽️' });
  const groceries = await svc.categories.create({
    householdId: hid,
    name: 'Продукти',
    parentId: food.id,
  });
  const cafe = await svc.categories.create({
    householdId: hid,
    name: 'Кафе й ресторани',
    parentId: food.id,
  });
  const taxi = await svc.categories.create({ householdId: hid, name: 'Таксі', icon: '🚕' });
  const salary = await svc.categories.create({
    householdId: hid,
    name: 'Зарплата',
    kind: 'income',
    icon: '💼',
  });

  let updateId = 100;
  let msgId = 1;
  let logIndex = 0;
  const transcript: string[] = [];
  const flush = () => {
    for (; logIndex < tg.log.length; logIndex++) {
      const e = tg.log[logIndex];
      if (!e) continue;
      transcript.push(
        `🤖 ${e.kind === 'edit' ? '(редагує картку) ' : ''}${e.text}${renderKeyboard(e.keyboard)}`,
      );
    }
  };
  const date = Math.floor(
    Date.parse(typeof clock() === 'string' ? (clock() as string) : NOW) / 1000,
  );

  async function say(text: string, opts: { updateId?: number; userId?: number } = {}) {
    transcript.push(`👤 ${text}`);
    await bot.handleUpdate({
      update_id: opts.updateId ?? ++updateId,
      message: {
        message_id: ++msgId,
        date,
        chat: { id: CHAT, type: 'private' },
        from: { id: opts.userId ?? TG_USER, username: 'maksym' },
        text,
      },
    });
    flush();
    return view(tg.last(CHAT));
  }

  /** Натиснути кнопку з таким текстом в останньому повідомленні, де вона є. */
  async function click(label: string) {
    const message = [...tg.messages]
      .reverse()
      .find((m) =>
        m.keyboard?.inline_keyboard.some((row) => row.some((b) => plain(b.text) === label)),
      );
    const button = message?.keyboard?.inline_keyboard.flat().find((b) => plain(b.text) === label);
    if (!message || !button) throw new Error(`Кнопку «${label}» не знайдено`);
    transcript.push(`👆 ${label}`);
    await bot.handleUpdate({
      update_id: ++updateId,
      callback_query: {
        id: `cb-${String(updateId)}`,
        from: { id: TG_USER },
        message: { message_id: message.messageId, date, chat: { id: CHAT, type: 'private' } },
        data: button.callback_data,
      },
    });
    flush();
    return view(tg.messages.find((m) => m.messageId === message.messageId));
  }

  async function link() {
    const l = await svc.telegram.createLink(hid, 'crab_family_bot');
    await say(`/start ${l.token}`);
  }

  const buttons = (m: { keyboard: InlineKeyboard | undefined } | undefined) =>
    m?.keyboard?.inline_keyboard.flat().map((b) => plain(b.text)) ?? [];

  return {
    tg,
    bot,
    mem,
    svc,
    hid,
    mono,
    cash,
    savings,
    usd,
    food,
    groceries,
    cafe,
    taxi,
    salary,
    say,
    click,
    link,
    buttons,
    transcript,
  };
}
