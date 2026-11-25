/**
 * Наповнює демо-акаунт реалістичними даними через ті самі RPC/таблиці, що й застосунок.
 *
 * Секрети лише з оточення, у логи не пишуться:
 *   SUPABASE_URL                 — напр. https://xxxx.supabase.co
 *   SUPABASE_ANON_KEY            — anon / publishable key
 *   SUPABASE_SERVICE_ROLE_KEY    — лише щоб створити/оновити користувача Auth
 *   CRABS_DEMO_PASSWORD          — пароль демо-акаунта
 *   DEMO_EMAIL                   — за замовчуванням demo@crabs.test
 *
 * Ідемпотентно: повторний запуск оновлює пароль і пропускає вже створені операції
 * (за ключем ідемпотентності `demo:v1:*`).
 *
 * Запуск: pnpm seed:demo
 */
const DEFAULT_EMAIL = 'demo@crabs.test';
const HOUSEHOLD_NAME = 'Демо-бюджет';
// Окреме імʼя, щоб демо-учасника не плутали з реальним власником акаунта.
const DISPLAY_NAME = 'Демо-користувач';
const TZ = 'Europe/Kyiv';
const PERIOD_START = '2026-08-26';
const PERIOD_END = '2026-11-25';
const IDEMPOTENCY_PREFIX = 'demo:v1:';
const RNG_SEED = 20261125;

type Source = 'manual' | 'telegram_text' | 'telegram_voice' | 'receipt';
type AccountKind = 'card' | 'cash' | 'savings' | 'usd';

interface CategoryRow {
  id: string;
  name: string;
  parent_id: string | null;
  kind: 'expense' | 'income';
}

interface AccountRow {
  id: string;
  name: string;
  currency: string;
  type: string;
}

interface PlannedTx {
  date: string;
  hour: number;
  minute: number;
  account: AccountKind;
  type: 'income' | 'expense';
  amountMinor: number;
  parent: string;
  child: string | null;
  merchant: string | null;
  note: string | null;
  source: Source;
  key: string;
  isShared: boolean;
}

interface PlannedTransfer {
  date: string;
  hour: number;
  from: AccountKind;
  to: AccountKind;
  fromMinor: number;
  toMinor: number | null;
  note: string;
  key: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required env ${name}`);
  }
  return value;
}

function envOr(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() !== '' ? value : fallback;
}

function redact(text: string): string {
  return text
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]')
    .replace(/sb_secret_[A-Za-z0-9_]+/g, '[redacted-key]')
    .replace(/sbp_[A-Za-z0-9]+/g, '[redacted-token]');
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected object, got ${typeof value}`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`Expected string ${field}`);
  }
  return value;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map((p) => Number(p));
  if (!y || !m || !d) throw new Error(`Bad date ${iso}`);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatIsoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function eachDate(from: string, to: string): string[] {
  const dates: string[] = [];
  const cur = parseIsoDate(from);
  const end = parseIsoDate(to);
  while (cur.getTime() <= end.getTime()) {
    dates.push(formatIsoDate(cur));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

function weekday(iso: string): number {
  // 0 = Sunday … 6 = Saturday, in calendar (UTC date = Kyiv date for our strings)
  return parseIsoDate(iso).getUTCDay();
}

function occurredAt(date: string, hour: number, minute: number): string {
  return `${date}T${pad(hour)}:${pad(minute)}:00+02:00`;
}

async function http<T>(
  url: string,
  key: string,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    token?: string;
    extraHeaders?: Record<string, string>;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    apikey: key,
    Authorization: `Bearer ${init.token ?? key}`,
    Accept: 'application/json',
    ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...init.extraHeaders,
  };
  const res = await fetch(`${url}${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status}: ${redact(text)}`);
  }
  if (text === '' || res.status === 204) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

async function ensureUser(
  url: string,
  serviceKey: string,
  email: string,
  password: string,
): Promise<string> {
  const created = await fetch(`${url}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email,
      password,
      email_confirm: true,
      user_metadata: { display_name: DISPLAY_NAME },
    }),
  });
  const createdText = await created.text();
  if (created.ok) {
    const row = asRecord(JSON.parse(createdText) as unknown);
    console.log('Created auth user', email);
    return asString(row.id, 'id');
  }
  // 422 — уже існує
  const listed = await http<{ users: unknown[] }>(
    url,
    serviceKey,
    '/auth/v1/admin/users?per_page=200',
    {
      method: 'GET',
    },
  );
  const match = listed.users.map((u) => asRecord(u)).find((u) => u.email === email);
  if (!match) {
    throw new Error(`Could not create or find user: ${redact(createdText)}`);
  }
  const id = asString(match.id, 'id');
  await http(url, serviceKey, `/auth/v1/admin/users/${id}`, {
    method: 'PUT',
    body: { password, email_confirm: true, user_metadata: { display_name: DISPLAY_NAME } },
  });
  console.log('Updated existing auth user', email);
  return id;
}

async function signIn(
  url: string,
  anonKey: string,
  email: string,
  password: string,
): Promise<string> {
  const data = await http<{ access_token?: unknown; error_description?: unknown }>(
    url,
    anonKey,
    '/auth/v1/token?grant_type=password',
    { method: 'POST', body: { email, password } },
  );
  return asString(data.access_token, 'access_token');
}

function catId(categories: CategoryRow[], parent: string, child: string | null): string {
  const top = categories.find((c) => c.name === parent && c.parent_id === null);
  if (!top) throw new Error(`Category not found: ${parent}`);
  if (!child) return top.id;
  const sub = categories.find((c) => c.name === child && c.parent_id === top.id);
  if (!sub) throw new Error(`Category not found: ${parent} / ${child}`);
  return sub.id;
}

interface ExpenseSpec {
  merchant: string;
  parent: string;
  child: string;
  min: number;
  max: number;
  source: Source;
  weight: number;
  account: AccountKind;
  isShared: boolean;
  weekendBoost?: number;
}

const EXPENSE_SPECS: ExpenseSpec[] = [
  {
    merchant: 'Сільпо',
    parent: 'Їжа',
    child: 'Продукти',
    min: 28_000,
    max: 165_000,
    source: 'receipt',
    weight: 8,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'АТБ',
    parent: 'Їжа',
    child: 'Продукти',
    min: 14_000,
    max: 92_000,
    source: 'receipt',
    weight: 7,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'Novus',
    parent: 'Їжа',
    child: 'Продукти',
    min: 36_000,
    max: 188_000,
    source: 'receipt',
    weight: 3,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'Фора',
    parent: 'Їжа',
    child: 'Продукти',
    min: 12_000,
    max: 64_000,
    source: 'receipt',
    weight: 3,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'Ринок',
    parent: 'Їжа',
    child: 'Продукти',
    min: 8_000,
    max: 42_000,
    source: 'telegram_text',
    weight: 2,
    account: 'cash',
    isShared: true,
  },
  {
    merchant: 'Aroma Kava',
    parent: 'Їжа',
    child: 'Кафе й ресторани',
    min: 6_500,
    max: 22_000,
    source: 'telegram_text',
    weight: 6,
    account: 'card',
    isShared: false,
    weekendBoost: 1.4,
  },
  {
    merchant: 'Lviv Croissants',
    parent: 'Їжа',
    child: 'Кафе й ресторани',
    min: 8_000,
    max: 28_000,
    source: 'telegram_text',
    weight: 4,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'McDonald’s',
    parent: 'Їжа',
    child: 'Кафе й ресторани',
    min: 15_000,
    max: 38_000,
    source: 'receipt',
    weight: 3,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'Піца Челентано',
    parent: 'Їжа',
    child: 'Кафе й ресторани',
    min: 32_000,
    max: 78_000,
    source: 'receipt',
    weight: 2,
    account: 'card',
    isShared: true,
    weekendBoost: 2,
  },
  {
    merchant: 'Локальна кавʼярня',
    parent: 'Їжа',
    child: 'Кафе й ресторани',
    min: 5_000,
    max: 16_000,
    source: 'telegram_text',
    weight: 5,
    account: 'cash',
    isShared: false,
  },
  {
    merchant: 'Glovo',
    parent: 'Їжа',
    child: 'Доставка їжі',
    min: 22_000,
    max: 62_000,
    source: 'telegram_text',
    weight: 3,
    account: 'card',
    isShared: false,
    weekendBoost: 1.6,
  },
  {
    merchant: 'Bolt Food',
    parent: 'Їжа',
    child: 'Доставка їжі',
    min: 24_000,
    max: 68_000,
    source: 'telegram_text',
    weight: 2,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'Bolt',
    parent: 'Транспорт',
    child: 'Таксі',
    min: 8_000,
    max: 28_000,
    source: 'telegram_text',
    weight: 5,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'Uklon',
    parent: 'Транспорт',
    child: 'Таксі',
    min: 9_000,
    max: 32_000,
    source: 'telegram_text',
    weight: 3,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'Київський метрополітен',
    parent: 'Транспорт',
    child: 'Громадський транспорт',
    min: 8_00,
    max: 4_000,
    source: 'manual',
    weight: 5,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'OKKO',
    parent: 'Транспорт',
    child: 'Пальне',
    min: 50_000,
    max: 140_000,
    source: 'receipt',
    weight: 2,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'WOG',
    parent: 'Транспорт',
    child: 'Пальне',
    min: 48_000,
    max: 130_000,
    source: 'receipt',
    weight: 2,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'Бажаємо здоровʼя',
    parent: "Здоров'я",
    child: 'Аптека',
    min: 9_000,
    max: 64_000,
    source: 'receipt',
    weight: 2,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'Аптека 911',
    parent: "Здоров'я",
    child: 'Аптека',
    min: 7_000,
    max: 42_000,
    source: 'receipt',
    weight: 2,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'SportLife',
    parent: "Здоров'я",
    child: 'Спорт',
    min: 80_000,
    max: 80_000,
    source: 'manual',
    weight: 1,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'Rozetka',
    parent: 'Покупки',
    child: 'Техніка',
    min: 29_000,
    max: 240_000,
    source: 'manual',
    weight: 1,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'EVA',
    parent: 'Покупки',
    child: 'Побутові товари',
    min: 12_000,
    max: 56_000,
    source: 'receipt',
    weight: 2,
    account: 'card',
    isShared: true,
  },
  {
    merchant: 'Reserved',
    parent: 'Покупки',
    child: 'Одяг і взуття',
    min: 49_000,
    max: 220_000,
    source: 'receipt',
    weight: 1,
    account: 'card',
    isShared: false,
  },
  {
    merchant: 'Планета Кіно',
    parent: 'Розваги та відпочинок',
    child: 'Кіно й події',
    min: 18_000,
    max: 52_000,
    source: 'manual',
    weight: 1,
    account: 'card',
    isShared: true,
    weekendBoost: 3,
  },
  {
    merchant: 'Board game club',
    parent: 'Розваги та відпочинок',
    child: 'Хобі',
    min: 25_000,
    max: 60_000,
    source: 'telegram_text',
    weight: 1,
    account: 'cash',
    isShared: true,
    weekendBoost: 2,
  },
  {
    merchant: 'Книгарня «Сім днів»',
    parent: 'Освіта',
    child: 'Книги',
    min: 18_000,
    max: 62_000,
    source: 'receipt',
    weight: 1,
    account: 'card',
    isShared: false,
  },
];

function pickSpec(rng: () => number, specs: ExpenseSpec[], date: string): ExpenseSpec {
  const weekend = weekday(date) === 0 || weekday(date) === 6;
  const weighted = specs.map((s) => ({
    s,
    w: s.weight * (weekend && s.weekendBoost ? s.weekendBoost : 1),
  }));
  const total = weighted.reduce((sum, x) => sum + x.w, 0);
  let r = rng() * total;
  for (const item of weighted) {
    r -= item.w;
    if (r <= 0) return item.s;
  }
  const fallback = specs.at(-1);
  if (!fallback) throw new Error('No expense specs');
  return fallback;
}

function buildPlan(rng: () => number): { txs: PlannedTx[]; transfers: PlannedTransfer[] } {
  const txs: PlannedTx[] = [];
  const transfers: PlannedTransfer[] = [];
  let seq = 0;
  const nextKey = (kind: string) => `${IDEMPOTENCY_PREFIX}${kind}:${++seq}`;

  const addTx = (partial: Omit<PlannedTx, 'key'> & { key?: string }): void => {
    txs.push({ ...partial, key: partial.key ?? nextKey('tx') });
  };

  const months = ['2026-09', '2026-10', '2026-11'];
  for (const month of months) {
    addTx({
      date: `${month}-05`,
      hour: 10,
      minute: 12,
      account: 'card',
      type: 'income',
      amountMinor: 4_800_000,
      parent: 'Зарплата',
      child: null,
      merchant: 'ТОВ «Демо Офіс»',
      note: 'Зарплата',
      source: 'manual',
      isShared: true,
    });
    addTx({
      date: `${month}-08`,
      hour: 9,
      minute: 4,
      account: 'card',
      type: 'expense',
      amountMinor: 25_000,
      parent: "Зв'язок і підписки",
      child: "Мобільний зв'язок та інтернет",
      merchant: 'Київстар',
      note: null,
      source: 'manual',
      isShared: true,
    });
    addTx({
      date: `${month}-09`,
      hour: 11,
      minute: 20,
      account: 'card',
      type: 'expense',
      amountMinor: 12_900,
      parent: "Зв'язок і підписки",
      child: 'Підписки',
      merchant: 'YouTube Premium',
      note: null,
      source: 'manual',
      isShared: true,
    });
    addTx({
      date: `${month}-11`,
      hour: 8,
      minute: 30,
      account: 'card',
      type: 'expense',
      amountMinor: 35_000,
      parent: "Зв'язок і підписки",
      child: "Мобільний зв'язок та інтернет",
      merchant: 'Київстар Дім',
      note: 'Інтернет',
      source: 'manual',
      isShared: true,
    });
    addTx({
      date: `${month}-14`,
      hour: 18,
      minute: 5,
      account: 'card',
      type: 'expense',
      amountMinor: month === '2026-11' ? 385_000 : month === '2026-10' ? 352_000 : 318_000,
      parent: 'Житло',
      child: 'Комунальні послуги',
      merchant: 'Київтеплоенерго',
      note: 'Комунальні',
      source: 'manual',
      isShared: true,
    });
    addTx({
      date: `${month}-03`,
      hour: 16,
      minute: 40,
      account: 'card',
      type: 'income',
      amountMinor: month === '2026-09' ? 28_400 : month === '2026-10' ? 31_200 : 26_800,
      parent: 'Кешбек і повернення',
      child: null,
      merchant: 'monobank',
      note: 'Кешбек',
      source: 'manual',
      isShared: true,
    });
    addTx({
      date: `${month}-12`,
      hour: 21,
      minute: 10,
      account: 'usd',
      type: 'expense',
      amountMinor: 799,
      parent: "Зв'язок і підписки",
      child: 'Підписки',
      merchant: 'Netflix',
      note: null,
      source: 'manual',
      isShared: true,
    });
    transfers.push({
      date: `${month}-10`,
      hour: 19,
      from: 'card',
      to: 'savings',
      fromMinor: 1_000_000,
      toMinor: 1_000_000,
      note: 'На заощадження',
      key: nextKey('tr'),
    });
    transfers.push({
      date: `${month}-18`,
      hour: 13,
      from: 'card',
      to: 'cash',
      fromMinor: 200_000,
      toMinor: 200_000,
      note: 'Зняття в банкоматі',
      key: nextKey('tr'),
    });
  }

  addTx({
    date: '2026-09-22',
    hour: 15,
    minute: 0,
    account: 'card',
    type: 'income',
    amountMinor: 850_000,
    parent: 'Фріланс і підробіток',
    child: null,
    merchant: 'Upwork',
    note: 'Проєкт вересень',
    source: 'manual',
    isShared: true,
  });
  addTx({
    date: '2026-10-21',
    hour: 15,
    minute: 30,
    account: 'usd',
    type: 'income',
    amountMinor: 22_000,
    parent: 'Фріланс і підробіток',
    child: null,
    merchant: 'Freelance',
    note: 'Оплата в доларах',
    source: 'manual',
    isShared: true,
  });
  addTx({
    date: '2026-09-07',
    hour: 12,
    minute: 0,
    account: 'card',
    type: 'expense',
    amountMinor: 50_000,
    parent: 'Благодійність',
    child: null,
    merchant: 'Повернись живим',
    note: 'Донат',
    source: 'manual',
    isShared: true,
  });
  addTx({
    date: '2026-11-04',
    hour: 12,
    minute: 20,
    account: 'card',
    type: 'expense',
    amountMinor: 30_000,
    parent: 'Благодійність',
    child: null,
    merchant: 'Повернись живим',
    note: 'Донат',
    source: 'manual',
    isShared: true,
  });
  addTx({
    date: '2026-10-03',
    hour: 19,
    minute: 40,
    account: 'card',
    type: 'expense',
    amountMinor: 80_000,
    parent: "Здоров'я",
    child: 'Спорт',
    merchant: 'SportLife',
    note: 'Абонемент',
    source: 'manual',
    isShared: false,
  });
  addTx({
    date: '2026-11-03',
    hour: 19,
    minute: 40,
    account: 'card',
    type: 'expense',
    amountMinor: 80_000,
    parent: "Здоров'я",
    child: 'Спорт',
    merchant: 'SportLife',
    note: 'Абонемент',
    source: 'manual',
    isShared: false,
  });
  addTx({
    date: '2026-09-19',
    hour: 17,
    minute: 15,
    account: 'usd',
    type: 'expense',
    amountMinor: 14_99,
    parent: "Зв'язок і підписки",
    child: 'Підписки',
    merchant: 'ChatGPT',
    note: null,
    source: 'manual',
    isShared: false,
  });
  addTx({
    date: '2026-10-19',
    hour: 17,
    minute: 15,
    account: 'usd',
    type: 'expense',
    amountMinor: 14_99,
    parent: "Зв'язок і підписки",
    child: 'Підписки',
    merchant: 'ChatGPT',
    note: null,
    source: 'manual',
    isShared: false,
  });
  addTx({
    date: '2026-11-19',
    hour: 17,
    minute: 15,
    account: 'usd',
    type: 'expense',
    amountMinor: 14_99,
    parent: "Зв'язок і підписки",
    child: 'Підписки',
    merchant: 'ChatGPT',
    note: null,
    source: 'manual',
    isShared: false,
  });
  addTx({
    date: '2026-10-28',
    hour: 20,
    minute: 5,
    account: 'usd',
    type: 'expense',
    amountMinor: 46_80,
    parent: 'Розваги та відпочинок',
    child: 'Хобі',
    merchant: 'Steam',
    note: 'Гра',
    source: 'manual',
    isShared: false,
  });

  const specs = EXPENSE_SPECS.filter(
    (s) => s.merchant !== 'Повернись живим' && s.merchant !== 'SportLife',
  );
  for (const date of eachDate(PERIOD_START, PERIOD_END)) {
    const day = weekday(date);
    const weekend = day === 0 || day === 6;
    const roll = rng();
    const count =
      roll < (weekend ? 0.2 : 0.28)
        ? 0
        : roll < (weekend ? 0.55 : 0.75)
          ? 1
          : roll < (weekend ? 0.88 : 0.94)
            ? 2
            : 3;
    // уникаємо днів, де вже є великі фіксовані платежі — залишаємо 0–1 випадкову
    const already = txs.filter((t) => t.date === date).length;
    const n = already >= 2 ? Math.min(count, 1) : count;
    for (let i = 0; i < n; i += 1) {
      const spec = pickSpec(rng, specs, date);
      addTx({
        date,
        hour: randInt(rng, weekend ? 11 : 8, 21),
        minute: randInt(rng, 0, 59),
        account: spec.account,
        type: 'expense',
        amountMinor: randInt(rng, spec.min, spec.max),
        parent: spec.parent,
        child: spec.child,
        merchant: spec.merchant,
        note: null,
        source: spec.source,
        isShared: spec.isShared,
      });
    }
  }

  transfers.push({
    date: '2026-09-30',
    hour: 11,
    from: 'card',
    to: 'savings',
    fromMinor: 500_000,
    toMinor: 500_000,
    note: 'Додатково в резерв',
    key: nextKey('tr'),
  });

  txs.sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour || a.minute - b.minute);
  transfers.sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour);
  return { txs, transfers };
}

function openingFor(
  kind: AccountKind,
  txs: PlannedTx[],
  transfers: PlannedTransfer[],
  cushion: number,
): number {
  let balance = 0;
  let min = 0;
  const events: { date: string; hour: number; delta: number }[] = [];
  for (const tx of txs) {
    if (tx.account !== kind) continue;
    events.push({
      date: tx.date,
      hour: tx.hour,
      delta: tx.type === 'income' ? tx.amountMinor : -tx.amountMinor,
    });
  }
  for (const tr of transfers) {
    if (tr.from === kind) events.push({ date: tr.date, hour: tr.hour, delta: -tr.fromMinor });
    if (tr.to === kind)
      events.push({ date: tr.date, hour: tr.hour, delta: tr.toMinor ?? tr.fromMinor });
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour);
  for (const ev of events) {
    balance += ev.delta;
    if (balance < min) min = balance;
  }
  const needed = min < 0 ? -min + cushion : cushion;
  return needed;
}

async function main(): Promise<void> {
  const url = required('SUPABASE_URL').replace(/\/$/, '');
  const anonKey = required('SUPABASE_ANON_KEY');
  const serviceKey = required('SUPABASE_SERVICE_ROLE_KEY');
  const password = required('CRABS_DEMO_PASSWORD');
  const email = envOr('DEMO_EMAIL', DEFAULT_EMAIL);
  const rng = mulberry32(RNG_SEED);
  const plan = buildPlan(rng);
  if (plan.txs.length < 120 || plan.txs.length > 200) {
    throw new Error(`Planned ${plan.txs.length} transactions, want 120–200`);
  }

  const openings: Record<AccountKind, number> = {
    card: openingFor('card', plan.txs, plan.transfers, 1_850_000),
    cash: openingFor('cash', plan.txs, plan.transfers, 120_000),
    savings: openingFor('savings', plan.txs, plan.transfers, 4_200_000),
    usd: openingFor('usd', plan.txs, plan.transfers, 65_000),
  };

  const userId = await ensureUser(url, serviceKey, email, password);
  const accessToken = await signIn(url, anonKey, email, password);
  const userApi = <T>(path: string, init?: Parameters<typeof http>[3]) =>
    http<T>(url, anonKey, path, { ...init, token: accessToken });

  const households = await userApi<
    { household_id: string; name: string; deleted_at: string | null }[]
  >('/rest/v1/rpc/my_households', { method: 'POST', body: {} });
  let householdId = households.find(
    (h) => h.name === HOUSEHOLD_NAME && h.deleted_at === null,
  )?.household_id;
  if (!householdId) {
    householdId = await userApi<string>('/rest/v1/rpc/create_household', {
      method: 'POST',
      body: {
        p_name: HOUSEHOLD_NAME,
        p_display_name: DISPLAY_NAME,
        p_base_currency: 'UAH',
        p_time_zone: TZ,
        p_locale: 'uk',
        p_month_start_day: 1,
      },
    });
    console.log('Created household', HOUSEHOLD_NAME);
  } else {
    console.log('Reusing household', HOUSEHOLD_NAME);
    await userApi('/rest/v1/rpc/set_current_household', {
      method: 'POST',
      body: { p_household_id: householdId },
    });
    // Старі запуски створювали профіль з чужим імʼям — вирівнюємо.
    await userApi(`/rest/v1/profiles?household_id=eq.${householdId}&user_id=eq.${userId}`, {
      method: 'PATCH',
      body: { display_name: DISPLAY_NAME },
    });
  }
  if (!householdId) throw new Error('Household id missing');

  let categories = await userApi<CategoryRow[]>(
    `/rest/v1/categories?household_id=eq.${householdId}&select=id,name,parent_id,kind&order=sort_order`,
  );
  const hasCharity = categories.some((c) => c.name === 'Благодійність' && c.parent_id === null);
  if (!hasCharity) {
    await userApi('/rest/v1/categories', {
      method: 'POST',
      body: {
        household_id: householdId,
        kind: 'expense',
        name: 'Благодійність',
        icon: '💛',
        sort_order: 95,
      },
      extraHeaders: { Prefer: 'return=minimal' },
    });
    categories = await userApi<CategoryRow[]>(
      `/rest/v1/categories?household_id=eq.${householdId}&select=id,name,parent_id,kind&order=sort_order`,
    );
    console.log('Added custom category Благодійність');
  }

  const accounts = await userApi<AccountRow[]>(
    `/rest/v1/accounts?household_id=eq.${householdId}&deleted_at=is.null&select=id,name,currency,type`,
  );
  const wanted: {
    kind: AccountKind;
    name: string;
    type: string;
    currency: string;
    sort: number;
  }[] = [
    { kind: 'card', name: 'Картка Моно', type: 'card', currency: 'UAH', sort: 10 },
    { kind: 'cash', name: 'Готівка', type: 'cash', currency: 'UAH', sort: 20 },
    { kind: 'savings', name: 'Ощадний рахунок', type: 'savings', currency: 'UAH', sort: 30 },
    { kind: 'usd', name: 'Картка USD', type: 'card', currency: 'USD', sort: 40 },
  ];
  const byKind: Record<AccountKind, string> = {
    card: '',
    cash: '',
    savings: '',
    usd: '',
  };
  for (const acc of wanted) {
    const existing = accounts.find((a) => a.name === acc.name);
    if (existing) {
      byKind[acc.kind] = existing.id;
      continue;
    }
    const created = await userApi<AccountRow[]>('/rest/v1/accounts', {
      method: 'POST',
      body: {
        household_id: householdId,
        name: acc.name,
        type: acc.type,
        currency: acc.currency,
        opening_balance_minor: openings[acc.kind],
        sort_order: acc.sort,
      },
      extraHeaders: { Prefer: 'return=representation' },
    });
    const row = created[0];
    if (!row) throw new Error(`Failed to create account ${acc.name}`);
    byKind[acc.kind] = row.id;
    console.log('Created account', acc.name);
  }
  await userApi('/rest/v1/rpc/set_default_account', {
    method: 'POST',
    body: { p_household_id: householdId, p_account_id: byKind.card },
  });

  // Чи є вже згенеровані операції цього скрипта?
  const existingKeys = await userApi<{ idempotency_key: string }[]>(
    `/rest/v1/transactions?household_id=eq.${householdId}&idempotency_key=like.${IDEMPOTENCY_PREFIX}*&select=idempotency_key`,
  );
  const have = new Set(existingKeys.map((r) => r.idempotency_key));
  const existingTr = await userApi<{ idempotency_key: string | null }[]>(
    `/rest/v1/transfers?household_id=eq.${householdId}&idempotency_key=like.${IDEMPOTENCY_PREFIX}*&select=idempotency_key`,
  );
  for (const row of existingTr) {
    if (row.idempotency_key) have.add(row.idempotency_key);
  }

  let nbuUsd: number | null = null;
  try {
    const rates = await http<{ rate: number }[]>(
      url,
      serviceKey,
      '/rest/v1/fx_rates?source=eq.nbu&household_id=is.null&base_currency=eq.USD&quote_currency=eq.UAH&select=rate&order=rate_date.desc&limit=1',
    );
    if (rates[0] && Number.isFinite(rates[0].rate)) nbuUsd = rates[0].rate;
  } catch (error) {
    console.log(
      'NBU USD rate lookup skipped:',
      error instanceof Error ? redact(error.message) : 'error',
    );
  }

  let createdTx = 0;
  for (const tx of plan.txs) {
    if (have.has(tx.key)) continue;
    const body: Record<string, unknown> = {
      p_household_id: householdId,
      p_account_id: byKind[tx.account],
      p_type: tx.type,
      p_amount_minor: tx.amountMinor,
      p_occurred_at: occurredAt(tx.date, tx.hour, tx.minute),
      p_local_date: tx.date,
      p_category_id: catId(categories, tx.parent, tx.child),
      p_is_shared: tx.isShared,
      p_source: tx.source,
      p_idempotency_key: tx.key,
    };
    if (tx.merchant) body.p_merchant = tx.merchant;
    if (tx.note) body.p_note = tx.note;
    if (tx.account === 'usd' && nbuUsd === null) {
      body.p_fx_rate = 41.6;
      body.p_fx_rate_source = 'manual';
    }
    await userApi('/rest/v1/rpc/create_transaction', { method: 'POST', body });
    createdTx += 1;
  }

  let createdTr = 0;
  for (const tr of plan.transfers) {
    if (have.has(tr.key)) continue;
    await userApi('/rest/v1/rpc/create_transfer', {
      method: 'POST',
      body: {
        p_household_id: householdId,
        p_from_account_id: byKind[tr.from],
        p_to_account_id: byKind[tr.to],
        p_from_amount_minor: tr.fromMinor,
        p_to_amount_minor: tr.toMinor,
        p_occurred_at: occurredAt(tr.date, tr.hour, 0),
        p_local_date: tr.date,
        p_note: tr.note,
        p_source: 'manual',
        p_idempotency_key: tr.key,
      },
    });
    createdTr += 1;
  }
  console.log(`Transactions created this run: ${createdTx}, transfers: ${createdTr}`);

  const limitMonth = '2026-09-01';
  const limits: { parent: string | null; amount: number; warn: number }[] = [
    { parent: 'Їжа', amount: 1_200_000, warn: 80 },
    { parent: 'Транспорт', amount: 500_000, warn: 80 },
    { parent: 'Розваги та відпочинок', amount: 300_000, warn: 85 },
    { parent: "Зв'язок і підписки", amount: 80_000, warn: 90 },
  ];
  for (const lim of limits) {
    await userApi('/rest/v1/rpc/set_budget_limit', {
      method: 'POST',
      body: {
        p_household_id: householdId,
        p_category_id: lim.parent ? catId(categories, lim.parent, null) : null,
        p_month: limitMonth,
        p_amount_minor: lim.amount,
        p_warn_pct: lim.warn,
      },
    });
  }
  console.log('Set 4 monthly limits');

  const existingGoals = await userApi<{ id: string; name: string }[]>(
    `/rest/v1/goals?household_id=eq.${householdId}&archived_at=is.null&select=id,name`,
  );
  async function ensureGoal(
    name: string,
    target: number,
    deadline: string,
    priority: number,
    amounts: [string, number][],
  ) {
    let goal = existingGoals.find((g) => g.name === name);
    if (!goal) {
      const created = await userApi<{ id: string; name: string }[]>('/rest/v1/goals', {
        method: 'POST',
        body: {
          household_id: householdId,
          name,
          target_minor: target,
          deadline,
          account_id: byKind.savings,
          priority,
          is_shared: true,
        },
        extraHeaders: { Prefer: 'return=representation' },
      });
      const row = created[0];
      if (!row) throw new Error(`Failed to create goal ${name}`);
      goal = row;
      console.log('Created goal', name);
    }
    const contrib = await userApi<{ id: string }[]>(
      `/rest/v1/goal_contributions?goal_id=eq.${goal.id}&select=id`,
    );
    if (contrib.length === 0) {
      for (const [date, amount] of amounts) {
        await userApi('/rest/v1/goal_contributions', {
          method: 'POST',
          body: {
            household_id: householdId,
            goal_id: goal.id,
            amount_minor: amount,
            local_date: date,
            note: 'Поповнення',
          },
          extraHeaders: { Prefer: 'return=minimal' },
        });
      }
      console.log('Added contributions for', name);
    }
  }
  await ensureGoal('Відпустка', 8_000_000, '2027-07-01', 1, [
    ['2026-09-10', 1_000_000],
    ['2026-10-10', 1_000_000],
    ['2026-11-10', 1_000_000],
    ['2026-09-30', 500_000],
  ]);
  await ensureGoal('Резервний фонд', 5_000_000, '2027-01-01', 2, [
    ['2026-09-10', 400_000],
    ['2026-10-10', 400_000],
    ['2026-11-10', 400_000],
  ]);

  const rulesWanted = [
    { pattern: 'сільпо', parent: 'Їжа', child: 'Продукти' },
    { pattern: 'netflix', parent: "Зв'язок і підписки", child: 'Підписки' },
  ];
  const existingRules = await userApi<{ pattern: string }[]>(
    `/rest/v1/merchant_rules?household_id=eq.${householdId}&select=pattern`,
  );
  const ruleSet = new Set(existingRules.map((r) => r.pattern));
  for (const rule of rulesWanted) {
    if (ruleSet.has(rule.pattern)) continue;
    await userApi('/rest/v1/rpc/learn_merchant_rule', {
      method: 'POST',
      body: {
        p_household_id: householdId,
        p_pattern: rule.pattern,
        p_category_id: catId(categories, rule.parent, rule.child),
      },
    });
    console.log('Learned rule', rule.pattern);
  }

  // Перевірка: логін паролем + дані під RLS.
  const verifyToken = await signIn(url, anonKey, email, password);
  const verify = <T>(path: string, init?: Parameters<typeof http>[3]) =>
    http<T>(url, anonKey, path, { ...init, token: verifyToken });
  const vHouseholds = await verify<{ household_id: string; name: string; is_current: boolean }[]>(
    '/rest/v1/rpc/my_households',
    { method: 'POST', body: {} },
  );
  const current = vHouseholds.find((h) => h.household_id === householdId);
  const vAccounts = await verify<{ name: string; currency: string }[]>(
    `/rest/v1/accounts?household_id=eq.${householdId}&deleted_at=is.null&select=name,currency`,
  );
  // count header is more reliable than a page of rows
  const countRes = await fetch(
    `${url}/rest/v1/transactions?household_id=eq.${householdId}&deleted_at=is.null&select=id`,
    {
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${verifyToken}`,
        Prefer: 'count=exact',
        Range: '0-0',
      },
    },
  );
  const contentRange = countRes.headers.get('content-range');
  const txCount = contentRange?.split('/')[1] ?? 'unknown';
  const vGoals = await verify<{ name: string }[]>(
    `/rest/v1/goals?household_id=eq.${householdId}&archived_at=is.null&select=name`,
  );
  const vLimits = await verify<{ budget_id: string }[]>(
    `/rest/v1/budget_limits?household_id=eq.${householdId}&select=budget_id`,
  );
  const vRules = await verify<{ pattern: string }[]>(
    `/rest/v1/merchant_rules?household_id=eq.${householdId}&select=pattern`,
  );
  const valuations = await verify<
    { account_id: string; balance_minor: number; base_balance_minor: number | null }[]
  >('/rest/v1/rpc/account_valuations', {
    method: 'POST',
    body: { p_household_id: householdId },
  });

  console.log('--- demo seed summary ---');
  console.log(`email: ${email}`);
  console.log(`household: ${current?.name ?? HOUSEHOLD_NAME}`);
  console.log(`accounts: ${vAccounts.map((a) => `${a.name} (${a.currency})`).join(', ')}`);
  console.log(`transactions (active): ${txCount}`);
  console.log(
    `planned transactions: ${plan.txs.length}, planned transfers: ${plan.transfers.length}`,
  );
  console.log(`limits: ${new Set(vLimits.map((l) => l.budget_id)).size}`);
  console.log(`goals: ${vGoals.map((g) => g.name).join(', ')}`);
  console.log(`rules: ${vRules.map((r) => r.pattern).join(', ')}`);
  console.log(`valuation rows: ${valuations.length}`);
  if (!current) throw new Error('Household not visible under RLS after password login');
  if (vAccounts.length < 4) throw new Error('Expected 4 accounts under RLS');
  if (txCount !== 'unknown' && Number(txCount) < 120) {
    throw new Error(`Expected at least 120 transactions, got ${txCount}`);
  }
}

await main();
