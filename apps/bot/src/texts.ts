import {
  type Account,
  type Category,
  type CurrencyCode,
  type LocalDate,
  type Money,
  formatMoney,
  parseMoney,
} from '@crab/core';

export const HELP = [
  'Як записувати:',
  '• кава 65 — витрата',
  '• таксі 240 вчора з моно — з датою і рахунком',
  '• зарплата +35к — дохід (к = тисячі)',
  '• переказ 2000 моно → готівка — переказ між рахунками',
  '• можна й своїми словами: «вчора в АТБ лишив 430», «мама подарувала 2000»',
  '• 🎙 або надішліть голосове — я розпізнаю текст',
  '',
  'Перед збереженням я завжди покажу картку з кнопками «Зберегти», «Змінити» і «Скасувати» — нічого не записую без вашого «Зберегти».',
  'Виправите категорію — запамʼятаю на наступний раз.',
  '',
  'Команди:',
  '/today — записи за сьогодні',
  '/month — підсумок місяця і бюджети',
  '/undo — скасувати останній запис (витрату, дохід чи переказ)',
  '/account — рахунок за замовчуванням',
  '/household — перемкнути household',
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
  'Голосові поки вимкнені: на сервері не налаштовано AI (OPENAI_API_KEY). Напишіть текстом, наприклад «кава 65».';

export const VOICE_TOO_LONG = 'Голосове задовге — до 2 хвилин, будь ласка. Або напишіть текстом.';

export const VOICE_FAILED =
  '⚠️ Не вдалося розпізнати голосове (сервіс недоступний). Спробуйте ще раз або напишіть текстом.';

export const VOICE_EMPTY = 'Не почув слів у голосовому. Спробуйте ще раз або напишіть текстом.';

export const PHOTO_LATER =
  '📷 Фото чеків зʼявляться в наступній фазі (розпізнавання позицій чека). Поки що напишіть суму текстом або голосом, наприклад «продукти 1250 сільпо».';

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
