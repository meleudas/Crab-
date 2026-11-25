import {
  type Account,
  type Category,
  type CurrencyCode,
  type LocalDate,
  type Money,
  formatMoney,
  parseMoney,
  retryAfterText,
} from '@crab/core';

export const HELP = [
  'Як записувати:',
  '• кава 65 — витрата',
  '• таксі 240 вчора з моно — з датою і рахунком',
  '• зарплата +35к — дохід (к = тисячі)',
  '• переказ 2000 моно → готівка — переказ між рахунками',
  '• можна й своїми словами: «вчора в АТБ лишив 430», «мама подарувала 2000»',
  '• 🎙 або надішліть голосове — я розпізнаю текст',
  '• 📷 або сфотографуйте чек — розберу позиції за категоріями',
  '• ❓ питання із «?» в кінці — відповість AI-порадник: «скільки пішло на кафе цього місяця?»',
  '',
  'Перед збереженням я завжди покажу картку з кнопками «Зберегти», «Змінити» і «Скасувати» — нічого не записую без вашого «Зберегти».',
  'Виправите категорію — запамʼятаю на наступний раз.',
  '',
  'Команди:',
  '/today — записи за сьогодні',
  '/month — підсумок місяця і бюджети',
  '/ask — запитати AI-порадника (витрати, бюджети, цілі; бюджет чи ціль — лише з підтвердженням)',
  '/goals — цілі накопичень і «внесок»',
  '/payments — регулярні платежі: що записати і що попереду',
  '/undo — скасувати останній запис (витрату, дохід, переказ або весь чек)',
  '/account — рахунок за замовчуванням',
  '/household — перемкнути household',
  '/confirm 123456 — підтвердити важливе видалення кодом з листа',
  '/cancel — скасувати незбережену чернетку',
  '/help — ця довідка',
].join('\n');

export const NOT_LINKED = [
  '👋 Це бот Crab для обліку сімейних витрат.',
  'Щоб почати, відкрийте Crab у браузері → Налаштування → Telegram → «Привʼязати Telegram» і перейдіть за посиланням (діє 10 хвилин).',
].join('\n');

export const LINK_INVALID =
  'Посилання недійсне або прострочене (діє 10 хвилин). Створіть нове в Налаштуваннях → Telegram.';

export const NO_HOUSEHOLD = 'У вас ще немає household. Створіть його у web-застосунку Crab.';

export const NO_AMOUNT =
  'Не знайшов суму. Приклади: «кава 65», «таксі 240 вчора», «переказ 2000 моно → готівка». /help — довідка.';

export const VOICE_NO_AI =
  'Голосові поки вимкнені: на сервері не налаштовано AI (OPENROUTER_API_KEY). Напишіть текстом, наприклад «кава 65».';

export const VOICE_TOO_LONG = 'Голосове задовге — до 2 хвилин, будь ласка. Або напишіть текстом.';

export const VOICE_FAILED =
  '⚠️ Не вдалося розпізнати голосове (сервіс недоступний). Спробуйте ще раз або напишіть текстом.';

export const VOICE_EMPTY = 'Не почув слів у голосовому. Спробуйте ще раз або напишіть текстом.';

export const PHOTO_NO_AI =
  'Розпізнавання чеків вимкнене: на сервері не налаштовано AI (OPENROUTER_API_KEY). Напишіть суму текстом, наприклад «продукти 1250 сільпо».';

export const AI_CAPPED_VOICE =
  '⏸ Денний ліміт витрат на AI для вашого household вичерпано — голосові й фото чеків запрацюють завтра (або owner підніме ліміт у web → Налаштування). Текстом записувати можна: «кава 65».';

export const AI_CAPPED_PHOTO =
  '⏸ Денний ліміт витрат на AI для вашого household вичерпано — фото чеків запрацюють завтра (або owner підніме ліміт у web → Налаштування). Поки напишіть суму текстом: «продукти 1250 сільпо».';

const usd = (v: number) => `$${v.toFixed(2)}`;

/** Фаза 10 (рішення 67): алерт власнику про витрати на AI за день. */
export function aiCostAlertText(a: {
  name: string;
  threshold: number;
  spentUsd: number;
  limitUsd: number;
}): string {
  if (a.threshold >= 100)
    return [
      `⛔ Денний ліміт AI household «${a.name}» вичерпано: ${usd(a.spentUsd)} з ${usd(a.limitUsd)}.`,
      'До кінця дня (за часом household) голосові, фото чеків, порадник і AI-коментарі в дайджестах не працюють. Текстом записувати можна.',
      'Підняти ліміт — web → Налаштування → AI-розпізнавання.',
    ].join('\n');
  return [
    `💸 AI-витрати household «${a.name}» сьогодні: ${usd(a.spentUsd)} з ${usd(a.limitUsd)} денного ліміту (${String(a.threshold)}%).`,
    'Ліміт змінює owner у web → Налаштування → AI-розпізнавання.',
  ].join('\n');
}

/** Фаза 10: ліміт частоти household (рішення 64). */
export function rateLimitedText(retryAfterSec: number): string {
  return `⏳ Забагато повідомлень від вашого household за кілька хвилин. Я відповім знову за ${retryAfterText(retryAfterSec)} — нічого не загублено, просто повторіть.`;
}

export function aiRateLimitedText(retryAfterSec: number): string {
  return `⏳ Забагато AI-запитів від вашого household за годину (голос, чеки, порадник). Спробуйте за ${retryAfterText(retryAfterSec)}. Текстом записувати можна й зараз: «кава 65».`;
}

export const AI_RATE_NOTE = 'ℹ️ Забагато AI-запитів за годину — розібрав за правилами, перевірте.';

export const AI_CAPPED_NOTE = 'ℹ️ Денний ліміт AI вичерпано — розібрав за правилами, перевірте.';

export const RECEIPT_PROCESSING = '🧾 Прийняв чек, обробляю… (зазвичай до 30 с)';

export const RECEIPT_TOO_BIG = 'Фото завелике (до 10 МБ). Надішліть стиснене фото чека.';

export const RECEIPT_NOT_RECEIPT =
  'На фото не бачу чека. Сфотографуйте чек цілком, рівно і при доброму світлі — або напишіть суму текстом.';

export const RECEIPT_FAILED =
  '⚠️ Не вдалося розпізнати чек (сервіс недоступний або фото нечитабельне). Спробуйте ще раз або напишіть суму текстом.';

export const BAD_AMOUNT = 'Не розібрав суму. Приклади: 65, 65,50, 1 250, 1.5к.';

export function money(m: Money): string {
  return formatMoney(m, { fraction: 'auto' });
}

export function amountText(value: string, currency: CurrencyCode): string {
  return money(parseMoney(value, { defaultCurrency: currency }));
}

export function dateText(date: LocalDate, today: LocalDate): string {
  const [y, m, d] = date.split('-');
  const plain = `${d ?? ''}.${m ?? ''}.${y ?? ''}`;
  if (date === today) return `сьогодні, ${plain}`;
  const t = new Date(`${today}T00:00:00Z`).getTime();
  const diff = Math.round((t - new Date(`${date}T00:00:00Z`).getTime()) / 86_400_000);
  if (diff === 1) return `вчора, ${plain}`;
  if (diff === 2) return `позавчора, ${plain}`;
  return plain;
}

export function accountLabel(a: Account | undefined): string {
  if (!a) return '—';
  return a.currency === 'UAH' ? a.name : `${a.name} (${a.currency})`;
}

export function categoryLabel(c: Category | undefined, all: readonly Category[]): string {
  if (!c) return 'без категорії';
  const parent = c.parentId ? all.find((p) => p.id === c.parentId) : undefined;
  const icon = c.icon ?? parent?.icon;
  const name = parent ? `${parent.name} › ${c.name}` : c.name;
  return icon ? `${icon} ${name}` : name;
}

export const MONTHS = [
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

/** `2026-11` → «Листопад 2026». */
export function monthName(key: string): string {
  const [y = '', m = '1'] = key.split('-');
  const name = MONTHS[Number(m) - 1] ?? key;
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${y}`;
}

/** `2026-11-24` → «24.11». */
export function shortDate(date: LocalDate): string {
  const [, m = '', d = ''] = date.split('-');
  return `${d}.${m}`;
}
