# Crab-

AI-асистент особистих фінансів і чеків: Telegram-бот для швидкого введення витрат (текст, фото чека, голос) + web-дашборд для аналітики. Бекенд — Supabase (Postgres + Auth + Storage). Джерело істини — Postgres; AI лише перетворює людський ввід на структуровані дані й пояснює цифри.

Повне ТЗ: [`docs/SPEC.md`](docs/SPEC.md). Реалізовано **фазу 0** (оточення + доменне ядро грошей і дат), **фазу 1** (схема БД, RLS, household, запрошення, Telegram-токени) і **фазу 2** (RPC транзакцій з undo, прикладні сервіси ядра, web-застосунок). Модель даних і доступу: [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md).

## Структура

```
apps/
  web/            # web-застосунок: Vite + React + TanStack Query (UI українською, готовий до en)
  bot/            # Telegram-бот (каркас, логіка — з фази 4)
packages/
  core/           # доменне ядро (гроші, FX, дати) + прикладні сервіси (src/app) + типи БД
  supabase/       # адаптер FinanceRepository поверх supabase-js (RLS, RPC, мапінг помилок)
supabase/
  config.toml     # локальний Supabase
  migrations/     # SQL-міграції: схема, RLS, RPC
  tests/database/ # pgTAP-тести БД (RLS «чужий користувач», ролі, констрейнти)
docs/SPEC.md      # ТЗ
docs/DATA_MODEL.md # схема і модель доступу
```

`@crab/core` не має I/O. Доменна частина (гроші, дати) не знає про household_id, БД чи користувачів: налаштування household (валюта, таймзона, день початку місяця) передаються параметрами. Тому ядро однаково працює і для одного household, і для майбутнього multi-tenant SaaS.

Прикладні сервіси (`createFinanceServices(repo)`: транзакції, рахунки, категорії, household'и) працюють через порт `FinanceRepository`. Web і майбутній бот використовують ті самі сервіси: валідація (сума через `parseMoney` у валюті рахунку, дата в таймзоні household, тип категорії, дворівневе дерево) одна для всіх каналів. Запис іде через RPC, де БД сама рахує `local_date`, FX і `base_amount_minor` і пише аудит. Зведення місяця (доходи / витрати / різниця, розріз за категоріями) рахує БД (`period_summary`), а UI лише показує результат. Для тестів є `createMemoryRepository()`.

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
                  # інтеграційний тест адаптера: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY → pnpm test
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

## Web-застосунок локально

Стек: **Vite + React 19** (SPA), react-router, TanStack Query, supabase-js. Окремий сервер не потрібен: браузер ходить у Supabase з anon key і сесією користувача, а доступ обмежує RLS. Next.js не обрано, бо SSR і серверні роути тут нічого не дають (дашборд за логіном, без SEO), натомість додали б другий рантайм поруч із ботом. Спільне TS-ядро підключається напряму з воркспейсу.

```bash
pnpm supabase:start                      # Postgres + Auth + Mailpit (листи magic link)
cp apps/web/.env.example apps/web/.env.local
#   VITE_SUPABASE_URL=http://127.0.0.1:54321
#   VITE_SUPABASE_ANON_KEY=<ANON_KEY з `pnpm exec supabase status`>
pnpm dev:web                             # http://127.0.0.1:5173
```

Вхід — magic link: введіть будь-який email, лист з посиланням з'явиться в Mailpit: <http://127.0.0.1:54324>. Після входу можна створити домогосподарство або приєднатися за посиланням-запрошенням `/invite/<token>` (його створює owner у «Налаштуваннях»).

Що є в UI:

- **Операції:** бюджетний місяць з перемиканням ‹ ›, фільтри (рахунок, категорія разом із підкатегоріями, спільні/особисті), зведення доходів, витрат і різниці, розріз витрат за категоріями, форма додавання й редагування, видалення. Після кожної дії з'являється тоаст «Скасувати» (undo на сервері діє 15 хв).
- **Рахунки** з балансами (рахує БД), **категорії** (2 рівні, свої категорії й підкатегорії, архів), **налаштування** (назва, день початку місяця, таймзона, учасники, запрошення, видалення household з можливістю відновити протягом 30 днів).
- Перемикач household у шапці, вибір зберігається в `user_preferences.current_household_id`. Мова: UA за замовчуванням, EN перемикається в шапці (словники `apps/web/src/i18n`).

Збірка: `pnpm build:web` → `apps/web/dist`. Компонентні тести (Vitest + Testing Library, jsdom) запускаються разом з `pnpm test` поверх in-memory репозиторію.
