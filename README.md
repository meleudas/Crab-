# Crab-

AI-асистент особистих фінансів і чеків: Telegram-бот для швидкого введення витрат (текст, фото чека, голос) + web-дашборд для аналітики. Бекенд — Supabase (Postgres + Auth + Storage). Джерело істини — Postgres; AI лише перетворює людський ввід на структуровані дані й пояснює цифри.

Повне ТЗ: [`docs/SPEC.md`](docs/SPEC.md). Реалізовано **фазу 0** (оточення + доменне ядро грошей і дат) і **фазу 1** (схема БД, RLS, household, запрошення, Telegram-токени). Модель даних і доступу: [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md).

## Структура

```
apps/
  web/            # web-дашборд (каркас, UI — з фази 2)
  bot/            # Telegram-бот (каркас, логіка — з фази 4)
packages/
  core/           # спільне доменне ядро: гроші, валюти, FX, дати й таймзони, типи БД
supabase/
  config.toml     # локальний Supabase
  migrations/     # SQL-міграції: схема, RLS, RPC
  tests/database/ # pgTAP-тести БД (RLS «чужий користувач», ролі, констрейнти)
docs/SPEC.md      # ТЗ
docs/DATA_MODEL.md # схема і модель доступу
```

`@crab/core` не має I/O і не знає про household_id, БД чи користувачів: налаштування household (валюта, таймзона, день початку місяця) передаються параметрами. Тому ядро однаково працює і для одного household, і для майбутнього multi-tenant SaaS.

## Доменні правила (коротко)

- **Гроші** — `bigint` у мінімальних одиницях (копійки/центи) + валюта (`UAH` за замовчуванням, `USD`). Жодних float. Операції з різними валютами кидають `CurrencyMismatchError`.
- **Розподіл** (`allocate`, `splitEvenly`) — метод найбільших залишків: сума частин завжди дорівнює тоталу, копійки не губляться.
- **FX** — тільки через явний знімок курсу (`FxRateSnapshot`, курс — десятковий рядок). Одне округлення до мінімальної одиниці, за замовчуванням банківське (`half-even`).
- **Парсинг** — `parseMoney('1 250,00 грн')`; неоднозначні рядки на кшталт `1,250` не вгадуються, а дають помилку (бот перепитає).
- **Час** — момент зберігається в UTC (`timestamptz`), а для групування — окрема локальна дата household (`date`, таймзона за замовчуванням `Europe/Kyiv`). Межі днів і місяців рахуються DST-коректно; бюджетний місяць може починатися з будь-якого дня 1–28 і позначається місяцем, у якому закінчується (25.10–24.11 → `2026-11`).
- **«Сьогодні/вчора»** визначаються в таймзоні household, а не в UTC.

## Вимоги

- Node.js 24 (див. `.nvmrc`), pnpm 10 (`corepack enable`)
- Docker — лише для локального Supabase

## Встановлення

```bash
corepack enable
pnpm install
cp .env.example .env   # заповнити після `pnpm supabase:start`
```

## Перевірки

```bash
pnpm test         # Vitest
pnpm lint         # ESLint (strict type-checked)
pnpm typecheck    # tsc у всіх пакетах
pnpm format       # Prettier
pnpm check        # усе разом, як у CI
pnpm test:db      # pgTAP-тести БД (потрібен запущений локальний Supabase)
pnpm db:types     # перегенерувати TS-типи БД після зміни міграцій
```

## Локальний Supabase

Потрібен запущений Docker. CLI встановлюється як dev-залежність.

```bash
pnpm supabase:start   # піднімає Postgres, Auth, Storage, Studio; виводить URL і ключі
pnpm supabase:reset   # перестворює БД і застосовує supabase/migrations + seed.sql
pnpm supabase:stop
```

Studio: <http://127.0.0.1:54323>. Ключі з виводу `supabase start` кладуться в `.env` (у git — тільки `.env.example`). Service-role key ніколи не потрапляє у web-клієнт.

Нова міграція: `pnpm exec supabase migration new <назва>`. Після зміни схеми: `pnpm supabase:reset && pnpm test:db && pnpm db:types` (CI перевіряє, що типи не застаріли).
