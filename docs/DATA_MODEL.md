# Модель даних і доступу (фази 1–3)

Міграції: `supabase/migrations/`. Тести: `supabase/tests/database/` (pgTAP). Типи для TS: `packages/core/src/db/database.types.ts` (`pnpm db:types`).

## Tenant = household

- Кожна доменна таблиця має `household_id NOT NULL`. Організацій над household немає: білінг у майбутньому вішається на household окремою таблицею (`household_subscriptions` з FK на `households.id`), нічого в поточній схемі цього не блокує.
- Зв'язки всередині household зроблені **складеними FK** `(household_id, id)`. Транзакція фізично не може послатися на рахунок або категорію іншого household, навіть якщо клієнт підставить чужий `id`.
- Користувач може бути учасником кількох household (`profiles` — це членство, `unique (household_id, user_id)`). У MVP UI працює з одним.

## Таблиці

| Таблиця                | Призначення                                                       | Ключові правила                                                                                                              |
| ---------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `currencies`           | довідник валют (UAH, USD)                                         | збігається з `@crab/core` (є тест)                                                                                           |
| `households`           | tenant: назва, базова валюта, таймзона, мова, день початку місяця | таймзона перевіряється за `pg_timezone_names`; `month_start_day` 1–28; базову валюту не можна змінити, коли вже є транзакції |
| `profiles`             | членство user ↔ household, роль `owner`/`member`, ім'я            | завжди лишається хоча б один owner; коли виходить останній учасник, household видаляється                                    |
| `household_invites`    | запрошення другого учасника                                       | зберігається тільки sha256 токена; TTL до 30 днів, за замовчуванням 7; одноразове                                            |
| `telegram_links`       | Telegram-акаунт ↔ користувач (+ household, куди пише бот)         | один активний зв'язок на `telegram_user_id` і на користувача                                                                 |
| `telegram_link_tokens` | одноразові deep-link токени                                       | TTL рівно 10 хв (CHECK), тільки хеш; клієнт до таблиці доступу не має                                                        |
| `accounts`             | рахунки: тип, валюта, початковий баланс, порядок                  | валюту рахунку після створення змінити не можна (немає гранту)                                                               |
| `categories`           | ієрархія 2 рівні, `kind` expense/income, `is_system`              | системні категорії (11 базових витрат + підкатегорії, 5 доходів) копіюються в кожен новий household                          |
| `fx_rates`             | курси: глобальні НБУ (`household_id IS NULL`) і ручні household   | `numeric(20,10)`; джерело `nbu`/`manual`; один курс на пару/дату/джерело                                                     |
| `transactions`         | доходи й витрати                                                  | див. нижче                                                                                                                   |
| `transfers`            | перекази між рахунками                                            | не є ні доходом, ні витратою; в одній валюті суми рівні, між валютами обов'язковий курс                                      |
| `audit_log`            | хто, що, коли, через який канал, стан before/after                | пишуть лише тригери; читає лише owner                                                                                        |

Функція `account_balances(household_id)` повертає баланс за формулою: початковий + доходи − витрати − вихідні перекази + вхідні перекази. Soft-deleted рядки не враховуються. Баланс рахується по **всіх** транзакціях рахунку, тому він однаковий для owner і member, навіть якщо member не бачить чиюсь особисту витрату.

### transactions

- `amount_minor bigint > 0` у валюті рахунку; знак визначає `type`. `currency` має збігатися з валютою рахунку (тригер підставляє її сам, якщо не передано).
- `base_amount_minor` — сума в базовій валюті household. Для валюти ≠ базової обов'язковий FX-знімок (`fx_rate`, `fx_rate_source`, `fx_rate_date`). Знімок не перераховується заднім числом.
- `occurred_at timestamptz` (UTC) + `local_date date`. Якщо клієнт не передав `local_date`, тригер рахує її в таймзоні household. Коли household змінює таймзону, існуючі `local_date` **не перераховуються**.
- `is_shared`: спільна чи особиста. `source` + `raw_input` для відладки, `idempotency_key` унікальний у межах household (захист від повторної доставки Telegram-апдейту).
- Soft delete через `deleted_at`. Жорстке видалення доступне лише owner'у.
- Основний індекс: `(household_id, type, local_date, category_id) INCLUDE (base_amount_minor, …) WHERE deleted_at IS NULL`. Він покриває запит «витрати за період по категоріях». Додатково: `(household_id, account_id, local_date)` і `(household_id, user_id, local_date)` для аналітики з фільтром за рахунком або учасником; `fx_rates_nbu_date_idx` — вибірка курсів НБУ на дату.

Гроші в БД — `bigint`. Генератор типів мапить його в TS `number`, тож точність гарантована до 2^53 мінімальних одиниць. Дробове значення у вигляді рядка (`'65.5'`, саме так його надсилає PostgREST) відхиляється з помилкою `22P02`.

## Доступ (RLS)

Захист має два шари:

1. **Гранти** визначають, які таблиці й **колонки** взагалі можна змінювати. Наприклад, `household_id`, `user_id` і `currency` рахунку клієнт не змінює ніколи. `anon` бачить лише `currencies`.
2. **RLS-політики** визначають, які рядки доступні. Перевірки членства зроблені через `private.is_household_member()` / `private.is_household_owner()` (security definer, тож немає рекурсії через RLS `profiles`; схема `private` не опублікована в API).

| Дія                                                                     | owner | member                           | чужий користувач |
| ----------------------------------------------------------------------- | ----- | -------------------------------- | ---------------- |
| Бачити household, учасників, рахунки, категорії, перекази               | ✅    | ✅                               | ❌               |
| Бачити транзакції                                                       | усі   | спільні + свої особисті          | ❌               |
| Створювати/редагувати рахунки, кастомні категорії, транзакції, перекази | ✅    | ✅ (транзакції — свої і спільні) | ❌               |
| Редагувати системні категорії                                           | ✅    | ❌                               | ❌               |
| Налаштування household, ролі, запрошення, аудит                         | ✅    | ❌                               | ❌               |
| Жорстке видалення рядків                                                | ✅    | ❌                               | ❌               |
| Видалити (soft) / відновити household                                   | ✅    | ❌                               | ❌               |
| Змінити своє ім'я, вийти з household                                    | ✅    | ✅                               | —                |

`service_role` (сервер і бот) обходить RLS. Цей ключ ніколи не потрапляє в клієнт.

## Онбординг і RPC

- `create_household(name, display_name, …)` створює household, owner-профіль і системні категорії. Тригера на `auth.users` немає свідомо: користувач, який прийшов за запрошенням, не повинен отримувати зайвий порожній household.
- `create_household_invite(household_id)` → `accept_household_invite(token, display_name)` / `revoke_household_invite(id)`.
- `create_telegram_link_token(household_id)` повертає токен (48 hex, вміщується в `t.me/<bot>?start=`). `consume_telegram_link_token(token, telegram_user_id, username)` доступна лише `service_role` (бот, фаза 4).
- Канал аудиту: сервер робить `set local app.channel = 'telegram'`. Без цього аудит пише `web` для користувача і `system` для сервера.

## Тести

`pnpm test:db` (= `supabase test db`), потрібен запущений локальний Supabase. Файли:

- `01_rls_foreign_user` — користувач B не може select/insert/update/delete дані household A в жодній таблиці, не може послатися на них через FK і не має доступу до чужих RPC; anon не має доступу ні до чого.
- `02_roles_owner_member` — owner vs member, запрошення, Telegram-токени, баланси, видалення household.
- `03_constraints` — гроші, валюти, FX, дати й таймзони, категорії, перекази, ідемпотентність, аудит, індекси.

## Фаза 2: життєвий цикл household, транзакції через RPC, undo

Міграції `20261124130000_phase2_household_lifecycle.sql` і `20261124130100_phase2_transactions_rpc.sql`.

### Гранти за замовчуванням

Supabase автоматично видає `anon`/`authenticated` усі права на нові таблиці й `EXECUTE` на нові функції. Міграція фази 2 вимикає це (`alter default privileges … revoke`), тож кожна нова таблиця чи функція отримує права лише явним `grant`. Тест у `01_rls_foreign_user` перевіряє, що `anon` бачить тільки `currencies` і не може виконати жодної функції `public`.

### Soft delete household

- `delete_household(id)` (тільки owner) ставить `deleted_at`. Пряме `DELETE` / `UPDATE deleted_at` клієнту заборонене.
- Видалений household зникає з `is_household_member/owner`, тому всі його дані одразу стають недоступними через RLS. Owner бачить його в `my_households()` і може викликати `restore_household(id)` протягом **30 днів**.
- Коли household залишає останній учасник, тригер `private.tg_profiles_last_member` робить soft delete замість жорсткого видалення. Профіль при цьому лишається, щоб household можна було відновити. Якщо видаляють сам `auth.users` (каскад), рядок видаляється.
- `private.purge_deleted_households(interval default '30 days')` остаточно видаляє все, що старше за вікно. Якщо в образі Postgres є `pg_cron` (у Supabase, зокрема локальному, він є), міграція вмикає його і створює розклад `purge-deleted-households` (щодня о 03:17 UTC). Якщо `pg_cron` немає, ту саму функцію запускає зовнішній job через пряме підключення до БД: `select private.purge_deleted_households();`. Схема `private` не опублікована в API.

### Поточний household

`user_preferences(user_id, current_household_id, locale)` читає і змінює лише власник рядка. `set_current_household(id)` перевіряє членство, `my_households()` повертає household'и користувача з роллю, налаштуваннями та `is_current`. Новий профіль (створення household або прийняття інвайту) автоматично стає поточним. Бот (фаза 4) використає те саме поле для команди перемикання.

### Транзакції

| RPC                                                         | Що робить                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_transaction(...)`                                   | security invoker (працює RLS). Заповнює `local_date` за таймзоною household, валюту з рахунку, FX-знімок і `base_amount_minor`. Курс береться з явного параметра, інакше ручний курс household на дату, інакше НБУ за останні 7 днів. Якщо курсу немає — `P0002` з hint `fx_rate_missing`. Ідемпотентна за `idempotency_key`. |
| `update_transaction(id, patch jsonb)`                       | Приймає лише дозволені ключі (інші дають `42501`). Перераховує `local_date`, FX і base-суму.                                                                                                                                                                                                                                  |
| `delete_transaction(id)`                                    | soft delete (`deleted_at`).                                                                                                                                                                                                                                                                                                   |
| `undo_transaction(id)` / `undo_last_action(household_id)`   | Скасовує **мою** останню дію за `audit_log`: створення → soft delete, видалення → відновлення, редагування → попередній стан. Вікно — 15 хв (hint `undo_expired`). Якщо після мене запис змінив хтось інший — `40001` (hint `undo_conflict`).                                                                                 |
| `period_summary(household, from, to, account?, is_shared?)` | Суми `base_amount_minor` за типом і категорією за `[from, to)`. security invoker, тож member бачить зведення лише по тих транзакціях, які бачить у списку.                                                                                                                                                                    |

Округлення FX у БД — half-even, як у ядрі (`private.round_half_even`).

Тести: `04_household_lifecycle` (soft delete, відновлення, purge, останній учасник, перемикач, гранти), `05_transactions_rpc` (RPC, FX, ідемпотентність, undo і його вікно та конфлікти, зведення; сценарії owner / member / чужий користувач).

## Фаза 3: курси НБУ, оцінка рахунків, перекази, бюджети

Міграції `20261124150000_phase3_fx_nbu.sql`, `20261124150100_phase3_transfers_rpc.sql`, `20261124150200_phase3_budgets.sql`. До довідника валют додано `EUR`.

### Курси НБУ

- Глобальні курси (`fx_rates.household_id is null`, `source = 'nbu'`) пише лише сервер. Ручні курси household — його учасники (як і раніше).
- `private.find_nbu_rate(from, to, date)` повертає останній опублікований курс (`rate_date <= date`) без обмеження вікна, тож на вихідні й свята береться курс п'ятниці / передсвятковий. Пари без гривні рахуються крос-курсом через UAH (округлення до 10 знаків), датою курсу вважається старіша з двох.
- `private.find_fx_rate` (нові транзакції й перекази): спершу ручний курс household на саму дату, інакше НБУ. Тут змінено правило фази 2, де НБУ шукали лише за останні 7 днів.
- Імпорт: `private.request_nbu_rates(date)` надсилає запит через `pg_net` до `https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json&date=YYYYMMDD` і пише його в `private.nbu_import_log`. `private.process_nbu_responses()` забирає відповіді й викликає `private.ingest_nbu_rates(jsonb)`. Той імпортує лише валюти з `currencies` і на повторі оновлює курс на ту саму дату.
- Розклад `pg_cron`, у UTC: `nbu-rates-tomorrow` о 14:30 (курс на завтра, НБУ встановлює його по обіді), `nbu-rates-today` о 06:00 (страховка), `nbu-rates-process` кожні 10 хв. Якщо `pg_net` чи `pg_cron` немає (self-hosted Postgres), зовнішній job завантажує JSON НБУ і викликає `select private.ingest_nbu_rates('<json>'::jsonb);`.

### Оцінка рахунків

`account_valuations(household_id, on default today)` — security definer з перевіркою членства, як `account_balances`. Для кожного активного рахунку повертає баланс у його валюті (початковий + транзакції ± перекази) і `base_balance_minor` у базовій валюті household (half-even). Курс береться так: НБУ на дату, інакше останній ручний курс household. Також повертаються `fx_rate`, `fx_rate_source` і `fx_rate_date`. Якщо курсу немає, `base_balance_minor = null`: UI показує «немає курсу» і не додає такий рахунок у загальну суму (`accounts.netWorth`).

### Перекази

| RPC                                                                                                                                                | Що робить                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_transfer(household, from, to, from_amount, to_amount?, fx_rate?, occurred_at?, local_date?, note?, source?, raw_input?, idempotency_key?)` | security invoker. Та сама валюта: `to = from`, без курсу (різні суми → `22023`). Різні валюти: `to_amount` (тоді курс = to / from, `manual`), або `fx_rate` (to = from × курс, half-even), або курс на дату (`find_fx_rate`). Якщо курсу немає — `P0002` / `fx_rate_missing`. Той самий рахунок або сума ≤ 0 → `22023`. Ідемпотентний. |
| `update_transfer(id, patch jsonb)`                                                                                                                 | Ключі `from/to_account_id`, `from/to_amount_minor`, `fx_rate`, `occurred_at`, `local_date`, `note` (інші → `42501`). Ручний курс зберігається, якщо його явно не змінили.                                                                                                                                                              |
| `delete_transfer(id)` / `undo_transfer(id)`                                                                                                        | soft delete; undo за `audit_log` з тим самим 15-хвилинним вікном і `40001`-конфліктом, що й у транзакцій.                                                                                                                                                                                                                              |

Перекази не входять у `period_summary` і `budget_status`. `undo_last_action` (бот, фаза 4) поки скасовує лише транзакції.

### Бюджети

- `budgets(household_id, category_id null = загальний, warn_pct 1–100 default 80, deleted_at)` (ліміт із фази 4 — у `budget_limits`). Активний бюджет на категорію (або загальний) може бути лише один (унікальний індекс `nulls not distinct`). Категорія — лише витратна (`23514`), змінювати її в бюджеті не можна.
- RLS: читають усі учасники; з фази 4 створюють і змінюють теж усі учасники (у фазі 3 — лише owner). `DELETE` немає, архівують через `deleted_at`. Аудит — як для інших таблиць.
- `budget_status(household, from, to)` — security invoker. Рахує витрачене (`base_amount_minor` витрат категорії разом із підкатегоріями; для загального — усі витрати), залишок, `used_pct` і статус: `exceeded` (> ліміту), `warning` (≥ порогу), `ok`. Member бачить витрачене лише по видимих йому транзакціях, як у зведенні.
- Ліміт діє щомісяця; з фази 4 ліміти зберігаються по місяцях з історією (див. нижче). Rollover немає.

### Системні категорії

Перейменовувати й архівувати системні категорії може лише owner (RLS-політика фази 1). Власні категорії можуть змінювати всі учасники. Обидва сценарії перевіряє тест `08_budgets`.

Тести: `06_fx_nbu` (імпорт, вихідні → курс п'ятниці, крос-курси, оцінка рахунків, ручний fallback, розклад cron), `07_transfers`, `08_budgets`.

## Фаза 4: ліміти бюджетів по місяцях, Telegram-бот

Міграції `20261124170000_phase4_budget_months.sql` і `20261124170100_phase4_bot.sql`.

### Ліміти бюджетів по місяцях

- `budget_limits(household_id, budget_id, month, amount_minor > 0, created_by)`, `unique (budget_id, month)`. `month` — перший день **бюджетного місяця-мітки** (`YYYY-MM-01`; місяць 25.10–24.11 позначається `2026-11-01`). Змінювати `month` і `budget_id` не можна (`42501`), архівний бюджет нових лімітів не приймає (`23514`). Аудит — як для інших таблиць.
- Ефективний ліміт місяця — рядок з найпізнішим `month ≤` мітки місяця. Місяць без власного рядка успадковує попередній; ліміт, заданий на листопад, не змінює жовтень. Rollover немає.
- Міграція: колонку `budgets.amount_minor` перенесено в `budget_limits` з `month` = місяць створення бюджету (у таймзоні й з днем початку місяця household), після чого колонку видалено. Тобто наявні бюджети діють так само, як і до міграції, починаючи з місяця створення.
- `private.budget_month_of(date, start_day)` — мітка бюджетного місяця для дати.
- `set_budget_limit(household, category | null, month, amount_minor, warn_pct?)` — security invoker: створює бюджет, якщо його немає (поріг 80 %), і вставляє або оновлює ліміт місяця. Не перший день місяця або сума ≤ 0 — `22023`.
- `budget_status(household, from, to)` повертає ще й `limit_month` (з якого місяця діє ліміт). Бюджети без ліміту на цей місяць (створені пізніше) не показуються.
- RLS: усі учасники читають і змінюють бюджети й ліміти свого household; чужі — ні.

### Telegram-бот

- **Привʼязка:** web викликає `create_telegram_link_token` (фаза 1; токен 48 hex, TTL 10 хв, одноразовий) і показує `https://t.me/<bot>?start=<token>`. Бот (service_role) викликає `consume_telegram_link_token`. Відвʼязка — `telegram_links.status = 'revoked'` з web.
- **Сесія бота:** бот підписує короткий HS256 JWT (`sub` = користувач, `role = authenticated`, `crab_channel = telegram`, 5 хв) секретом `SUPABASE_JWT_SECRET`. Усі дані бот читає й пише під RLS цього користувача, через ті самі сервіси ядра, що й web. service_role потрібен лише для `consume_telegram_link_token`, `bot_resolve_telegram_user`, `bot_claim_update`, `bot_release_update`.
- **Канал аудиту:** `private.request_channel()` бере `app.channel` або claim `crab_channel` з JWT, тож записи бота мають `audit_log.channel = 'telegram'`. Транзакції й перекази з бота мають `source = 'telegram_text'`, `raw_input` = текст повідомлення, `idempotency_key = 'tg:draft:<id>'`.
- **Ідемпотентність webhook:** `private.telegram_updates(update_id)`. `bot_claim_update` повертає `false` для повторної доставки; якщо обробка впала, `bot_release_update` звільняє апдейт. pg_cron `purge-telegram-updates` щодня видаляє записи, старші за 7 днів.
- **Чернетки:** `bot_drafts(id bigint, household_id, user_id, chat_id, message_id, kind transaction|transfer, payload jsonb, status pending|saved|cancelled, awaiting, result_id, expires_at = +1 день)`. Бот працює без памʼяті між запитами, тож стан картки-попереднього перегляду зберігається тут. RLS: лише власні рядки.
- **Рахунок бота за замовчуванням:** `profiles.default_account_id` (FK на рахунок того ж household, `on delete set null`). RPC: `my_member_settings(household)` і `set_default_account(household, account | null)`.
- **`undo_last_entry(household)`** — моя остання дія з транзакцією або переказом у межах вікна undo (15 хв). Повертає `(entity_type, entity_id)`. Повторний виклик скасовує саме скасування.

Тести: `08_budgets` (історія лімітів, успадкування, керування учасником), `09_bot` (резолв, дедуплікація, purge, відвʼязка, рахунок за замовчуванням, чернетки, undo переказу й транзакції, канал аудиту, cron).

## Фаза 5: AI-парсер, навчання категорій, push-алерти бюджетів

Міграція `20261124190000_phase5_ai.sql`.

- **`transaction_source`** отримав значення `telegram_voice` (записи з голосових).
- **`merchant_rules(household_id, user_id, pattern, category_id, source, hits)`** — персональні правила «слово → категорія», `unique (household_id, user_id, pattern)`. `pattern` має від 2 до 80 символів у нижньому регістрі. RLS: лише власні рядки (owner не бачить правил member'а), змінювати можна лише `category_id`, `source` і `hits`. RPC `learn_merchant_rule(household, pattern, category)` — upsert, категорія має бути активною в цьому household (`P0002`). `touch_merchant_rule(id)` збільшує `hits`.
- **`llm_calls`** — журнал викликів AI: `purpose parse_entry|transcribe`, провайдер, модель, `prompt_version`, `status ok|invalid|error`, `error`, токени, `audio_seconds`, `cost_usd`, `latency_ms`, `accepted`, `corrected`. Тексту повідомлень тут немає. RLS: лише власні рядки. Оновлювати можна лише `accepted` і `corrected`.
- **`ai_parse_cache`** — кеш однакових AI-розборів (текст / фото чека): ключ `(user_id, household_id, purpose, content_hash, rules_version, prompt_version, model)`, `result jsonb`, `expires_at`. TTL 7 днів для тексту, 30 для чека. RLS: прямого доступу немає, лише RPC `lookup_ai_parse_cache` / `store_ai_parse_cache` під своїм JWT. Прострочені рядки прибирає `private.purge_ops`.
- **`profiles.notify_budget_telegram`** (за замовчуванням `true`). `my_member_settings` повертає ще й це поле, а `set_budget_notifications(household, enabled)` його змінює.
- **Черга `private.jobs(kind, household_id, payload, dedupe_key, status pending|running|done|failed, attempts, available_at, locked_at, last_error)`**. Унікальний `dedupe_key` серед `pending`. Тригер `transactions_budget_check` (після insert/update витрати, коли витрачене могло зрости) ставить `budget_check` з ключем `budget_check:<household>:<local_date>`. Функції лише для service_role:
  - `bot_claim_jobs(kind, limit)` — `for update skip locked`; «завислі» задачі (running > 5 хв) видаються повторно;
  - `bot_finish_job(id, error)` — помилка → повтор із наростаючою затримкою, після 5 спроб → `failed`; якщо на той самий ключ уже є свіжа задача, стара закривається;
  - `bot_budget_recipients(household)` — `(user_id, telegram_user_id)` учасників з активною привʼязкою та увімкненими алертами.
- **`budget_alerts(household_id, budget_id, user_id, month, level warning|exceeded, local_date)`** — `unique (budget_id, user_id, month, level)` (кожен рівень раз на бюджетний місяць) і `unique (budget_id, user_id, local_date)` (не частіше 1 разу на день на бюджет). `claim_budget_alert(budget, month, level, local_date)` (security invoker) → `true`, якщо алерт новий. RLS: лише свої. Чужий бюджет → `P0002`.
- **Розклад:** `private.kick_notifier()` щохвилини (pg_cron `kick-notifier`). Якщо є готові задачі, він через `pg_net` викликає `POST …/telegram-bot/notify` з URL і секретом із Vault (`crab_notifier_url`, `crab_notifier_secret`). Без секретів чи `pg_net` нічого не робить. `purge-jobs` щодня видаляє завершені задачі, старші за 7 днів.

Тести: `10_ai_notify` (правила лише свої, нормалізація, upsert, журнал AI і його незмінність, `telegram_voice`, тригер і дедуплікація задач, повтори, гранти service_role, отримувачі й перемикач, дедуплікація алертів за рівнем, місяцем і днем, cron).

## Фаза 6: чеки, Storage, ліміт AI, тихі години

Міграція `20261124210000_phase6_receipts.sql`.

- **`receipts(household_id, user_id, is_shared, status processing|parsed|failed|saved|discarded, storage_path, image_hash, mime_type, source telegram|web, merchant, total_minor, currency, purchased_on, fiscal_number, confidence, review[], ocr_payload, account_id, saved_at)`**. `storage_path` унікальний і має вигляд `<household_id>/<id>.<ext>`. RLS: читати — учасник household, якщо чек спільний, свій або ви owner; створювати — лише свій; змінювати — лише автор.
- **`receipt_items(receipt_id, position, name, quantity, amount_minor ≠ 0, category_id, category_source rule|ai|keywords|user, needs_review)`**: знижка — відʼємний рядок. Видно через видимий чек; змінює лише автор, поки чек не збережено/скасовано.
- **`transactions.receipt_id`** (FK `on delete set null`). Ставиться тригером із GUC `crab.receipt_id` під час `confirm_receipt`, тож undo бачить збереження чека як одну дію.
- **Storage**: бакет `receipts` (приватний, 10 МБ, jpeg/png/webp). Політики на `storage.objects`: читати — якщо видно чек з таким `storage_path`; завантажувати — автор, поки чек `processing`; видаляти — автор або owner.
- **RPC**:
  - `create_receipt(household, image_hash, mime, is_shared, source)` → чек із шляхом;
  - `set_receipt_parse(id, status, merchant, total, currency, date, fiscal, confidence, review, payload, items)` — замінює позиції;
  - `find_similar_receipts(id)` — збережені чеки з тим самим хешем (`image`) або merchant + сума + дата (`details`);
  - `confirm_receipt(id, account, items [{id, category_id}], total, date, merchant)` → транзакції, одна на категорію. Ідемпотентно (`receipt:<id>:<категорія>`). Помилки `22023`: `receipt_closed`, `category_kind`, `receipt_currency`, `receipt_total`, `receipt_sum_mismatch`, `receipt_group_negative`; не автор → `42501`;
  - `discard_receipt(id)` → `storage_path`; збережені записи йдуть у кошик;
  - `undo_last_entry` перемикає всі записи чека разом (`entity_type = receipts`).
- **Ліміт AI**: `households.ai_daily_limit_usd` (за замовчуванням 1.00, 0 — вимкнено). `ai_usage_today(household)` → `(spent_usd, limit_usd, local_date)`: сума `llm_calls.cost_usd` усіх учасників за місцеву добу (security definer — учасник бачить лише суму, не чужі рядки). `set_ai_daily_limit(household, usd)` — лише owner, 0–1000. `llm_calls.purpose` отримав `parse_receipt`, `bot_drafts.kind` — `receipt`.
- **Алерти**: прибрано `unique (budget_id, user_id, local_date)`; лишається «рівень раз на бюджетний місяць» (лише перетин порогу). `bot_claim_jobs` повертає ще `time_zone` household. `bot_defer_job(id, until)` відкладає задачу (тихі години) без витрати спроби.

Тести: `11_receipts` (шлях і бакет, політики Storage, розбір, видимість особистих чеків, групи й залишок округлення, ідемпотентність, блок розбіжності, дублі, undo, скасування, ліміт AI, алерти лише при перетині, `time_zone`, відкладення задач).

## Фаза 7: цілі, регулярні платежі, резерв бюджетів, дайджест

Міграція `20261124230000_phase7_goals_recurring.sql`, тести — `supabase/tests/database/12_goals_recurring.test.sql`.

### Цілі

- `goals` — назва, сума (мінорні одиниці базової валюти household), дедлайн, довідковий рахунок, пріоритет 1–5, `is_shared`, `archived_at`. Особисту ціль бачать автор і owner, спільну — усі учасники.
- `goal_contributions` — явні внески (сума ≠ 0; відʼємна — зняття). Внести можна у спільну ціль (будь-хто з учасників) або у свою; в архівну — ні. `list_goals(hid)` повертає цілі з сумою внесків, кількістю й датою останнього.
- Прогноз рахує ядро (`forecastGoals`): середні заощадження за 3 останні повні бюджетні місяці, цілі по черзі за пріоритетом.

### Регулярні платежі

- `recurring_payments` — назва, тип, сума у валюті рахунку, рахунок, категорія (тип має збігатися), продавець, періодичність `weekly | monthly | yearly` × `interval_count`, `anchor_date`, `next_due`, `remind`, `is_shared`, `active`. Дату N-ї оплати рахує `private.recurring_date` (рахується від `anchor_date`, тож кінець місяця не «зʼїжджає»: 31.01 → 28.02 → 31.03). Службовий `next_seq` змінюють лише тригери.
- `recurring_occurrences` — випадки оплати `pending | recorded | skipped` (унікально `payment_id + due_date`), звʼязок із транзакцією.
- `record_recurring_occurrence(occ, amount?, date?, account?)` створює транзакцію через `create_transaction` (джерело `recurring`, ключ ідемпотентності `recurring:<occ>`); `skip_recurring_occurrence(occ)`. Повторна дія на закритому випадку — 55000 (у ядрі `ConflictError`).
- Тригер `tg_transactions_match_recurring`: ручна транзакція з тим самим продавцем (без регістру/пробілів) у межах ±7 днів від дати закриває випадок або записує його і зсуває розклад.
- `recurring_commitments(hid, from, to)` — незакриті випадки й майбутні дати в періоді з сумою в базовій валюті (`valuation_rate`); з них ядро рахує «заплановано» в бюджетах (`BudgetLine.committed / projected / projectedStatus`). `budget_status` і push-алерти — лише фактичні витрати.

### Черги, розклад, сповіщення

- Нові види задач `private.jobs`: `recurring_due` (dedupe `recurring_due:<occ>`), `price_check` (тригер на витрати з продавцем, раз на household і день), `weekly_digest` (раз на тиждень на household).
- `private.schedule_recurring(now)` — pg_cron `schedule-recurring` (`3 * * * *`); `private.enqueue_weekly_digests(now)` — `weekly-digests` (`7 * * * *`, неділя з 19:00 за часом household). `public.bot_run_schedules(now)` (лише service_role) запускає обидва — для оточень без pg_cron.
- `bot_recurring_reminder(occ)`, `bot_digest_recipients(hid)`, `claim_price_alert(tx)` + таблиця `price_alerts` (одне попередження на транзакцію і отримувача).
- `profiles.notify_recurring_telegram`, `profiles.notify_digest_telegram` (+ `notify_budget_telegram` для алертів і змін цін); `set_notification_prefs(hid, budget?, recurring?, digest?)`; `my_member_settings` повертає всі три.

## Фаза 8: аналітика, експорт, Realtime

Міграція `20261125010000_phase8_analytics_realtime.sql`, тести — `supabase/tests/database/13_analytics.test.sql` (SQL-перевірка агрегатів проти сирих сум, конвертація, RLS) і `packages/supabase/src/analytics.integration.test.ts` (5 графіків дашборда проти сирих рядків таблиць, експорт понад 1000 рядків, Realtime).

### Агрегати (усі `security invoker`, крім net worth)

- `private.display_rate(hid, from, to, date)` — курс для показу: ручний курс household, інакше НБУ на дату (крос-курс через UAH); null — курсу немає.
- `private.analytics_rows(hid, from, to, currency, account?, category_ids?, user_id?, is_shared?)` — видимі користувачеві (RLS) операції періоду з сумою у валюті показу: `base_amount_minor`, перерахований за курсом на дату операції (half-even, `private.convert_minor`); без курсу — `null`.
- `analytics_totals(..., bucket 'day' | 'month' | 'period')` → `bucket, type, category_id, total_minor, tx_count, missing_count`. Місяць — бюджетний (`private.budget_month_of` з `month_start_day`). Перевірки: `to > from`, період ≤ 800 днів, коректний bucket (інакше 22023).
- `analytics_merchants(..., limit)` — топ продавців витрат: групування за `lower(btrim(merchant))`, назва — з останнього запису.
- `net_worth_series(hid, dates[], currency)` — `security definer` з перевіркою членства, ≤ 60 дат: баланс кожного активного рахунку на дату (opening + операції + перекази з `local_date ≤ дата`) і його вартість у валюті показу за курсом на дату (`null` — курсу немає).
- `analytics_currencies(hid)` — валюти перемикача: базова, валюти рахунків, валюти зі свіжим (14 днів) курсом НБУ.
- Довідник `currencies` доповнено `PLN`.

Ядро складає з цього дашборд (`services.analytics.dashboard`): один запит по місяцях за 13 місяців (cashflow 12 міс., MoM, YoY), один по днях за 2 місяці (накопичено проти попереднього), топ продавців, net worth на кінець кожного з 12 місяців. Власної арифметики над транзакціями ядро не робить.

### Експорт

`services.exports.file(query, 'csv' | 'xlsx', locale)` — таблиці з `listTransactions` / `listTransfers` (з пагінацією по 1000 рядків — ліміт PostgREST `max_rows`). XLSX будується без залежностей (`packages/core/src/export`: ZIP STORE + SpreadsheetML). Колонки «Операцій»: дата, тип, сума (зі знаком), валюта, сума в базовій валюті, базова валюта, рахунок, на рахунок, сума зарахування, категорія «Батьківська › Дочірня», продавець, нотатка, автор, видимість, джерело.

### Realtime

Публікація `supabase_realtime` (створюється, якщо її немає) містить: `transactions, transfers, accounts, categories, budgets, budget_limits, goals, goal_contributions, recurring_payments, recurring_occurrences, receipts, profiles, households`. Web підписується одним каналом на household (`household_id=eq.<id>`, для `households` — `id`); Realtime застосовує RLS, тож учасник не отримує подій про чужі особисті записи. Порт у ядрі — `LiveUpdates` (`createMemoryLiveUpdates` для тестів), адаптер — `createSupabaseLiveUpdates(client)`.

## Фаза 9: AI-порадник і місячний дайджест

Міграція `20261125030000_phase9_advisor.sql`.

### Таблиці

- `advisor_messages` — історія розмови з порадником: `household_id, user_id (default auth.uid()), role 'user' | 'assistant', content (1–8000), scope (період і фільтри відповіді, ≤ 2000), channel 'web' | 'telegram', created_at`. RLS: читати, писати й видаляти — **лише свої** рядки в household, де користувач — учасник (owner не бачить чужих розмов). Контекст моделі — останні 10 повідомлень (`ADVISOR_HISTORY`).
- `advisor_actions` — пропозиції порадника, що чекають підтвердження: `kind 'budget' | 'goal', payload jsonb (payload.kind = kind), summary, status 'pending' | 'confirmed' | 'cancelled', result_id (id створеного бюджету/цілі), resolved_at`. RLS — лише свої. Тригер `private.tg_advisor_actions_transition`: зміст дії незмінний; дозволені переходи `pending → confirmed | cancelled`, `confirmed → confirmed` (записати `result_id`) і `confirmed → pending` (якщо виконання впало, поки `result_id` порожній). Ядро «забирає» дію умовним `update … where status = 'pending'`, тож подвійне підтвердження (дві кнопки, два пристрої) виконує дію один раз.
- `llm_calls.purpose` += `advisor`, `digest_comment` — обидва входять у `ai_usage_today` (спільний денний ліміт household).

### Черга і розклад

- `private.jobs.kind` += `monthly_digest`; `private.enqueue_monthly_digests(now)` — у перший день бюджетного місяця (`households.month_start_day`) з 09:00 за часом household, якщо хтось у household має активний Telegram і `notify_digest_telegram`; ключ `monthly_digest:<hid>:<YYYY-MM завершеного місяця>` перевіряється серед усіх задач (раз на місяць). pg_cron — щогодини о :11; без pg_cron — через `bot_run_schedules()`, який тепер повертає ще й `monthly_digests`.

### Ядро і адаптер

- `services.advisor`: `history`, `record`, `clearHistory`, `pending`, `proposeBudget`, `proposeGoal`, `confirm`, `cancel`; порт — `listAdvisorMessages`, `addAdvisorMessage`, `clearAdvisorMessages`, `createAdvisorAction`, `getAdvisorAction`, `listAdvisorActions`, `transitionAdvisorAction(from, to)`.
- `services.digest.monthly({ householdId, monthKey? })` — за замовчуванням щойно завершений бюджетний місяць; усе з `analytics.dashboard`, `budgets.overview`, `goals.overview` (власної арифметики над транзакціями немає).
- `@crab/ai`: `runAdvisor` (цикл модель ↔ інструменти, до 5 раундів), `checkGrounding` (числа й дати відповіді проти результатів інструментів), `askAdvisor` (історія, ліміт, журнал, збереження), `digestComment`, `scriptedAdvisorReply` (фейкова модель), `evaluateAdvisor` (20 питань).

## Фаза 10: ліміти частоти, алерти вартості AI, бекапи, здоровʼя

Міграція `20261125050000_phase10_hardening.sql`. Схема `private` не опублікована в API.

### Ліміти частоти

- `private.rate_limit_counters (household_id, bucket, window_start, hits)` — фіксовані вікна; правила в `private.rate_limit_rule(bucket)`: `bot` 60 / 300 с, `ai` 60 / 3600 с (дзеркало `RATE_LIMITS` у `@crab/core`).
- `public.consume_rate_limit(household_id, bucket) → (allowed, hits, max_hits, retry_after_sec)` — `security definer`; учасник household (будь-хто з учасників) або `service_role`, інакше `P0002`; невідомий кошик — `22023`; anon не має `execute`. Лічильник спільний для household.
- Порт ядра: `consumeRateLimit`, сервіс — `households.consumeRate(householdId, bucket)`.

### Алерти вартості AI

- Тригер `llm_calls_cost_alert` (`after insert` на `llm_calls`) → `private.tg_llm_calls_cost_alert`: сума `cost_usd` household за локальний день проти `ai_daily_limit_usd`. Пороги 50 / 80 / 100% фіксуються в `private.ai_cost_alerts (household_id, local_date, threshold)`; у чергу (`private.jobs.kind` += `ai_cost_alert`, payload `local_date, threshold, spent_usd, limit_usd`, dedupe `ai_cost_alert:<hid>:<дата>:<поріг>`) іде лише найвищий новий поріг. Ліміт 0 і видалений household — без алертів.
- `public.bot_owner_recipients(household_id)` (`service_role`) — Telegram власника(ів) household для алерту.
- `llm_calls.error` записується вже замаскованим (`scrubText`, ≤ 500 символів).

### Бекапи й здоровʼя

- Бакет Storage `backups` — приватний, без політик (лише `service_role`).
- `private.backup_runs (object_path, bytes, status 'ok' | 'error', error, created_at)` і `public.ops_record_backup(object_path, bytes, status = 'ok', error = null)` (`service_role`).
- `public.ops_health() → jsonb` (`service_role`): `db`, `at`, `jobs {pending, overdue (> 15 хв), stale_running (> 10 хв), failed_24h, oldest_overdue_sec}`, `last_backup {at, age_hours, bytes} | null`, `cron [{name, active}] | null`.
- `private.purge_ops()` щодня (pg_cron `purge-ops`, 03:53 UTC): вікна лімітів старші за добу, позначки алертів вартості старші 90 днів, журнал бекапів старший 180 днів.

## Підтвердження важливих видалень

Таблиця `private.destructive_confirmations` зберігає лише хеш 6-цифрового коду (bcrypt) і хеш токена посилання (SHA-256), разом із дією, цілями, терміном (15 хв) і лічильником спроб (макс. 5). Клієнт викликає `preview_destructive_action`, далі Edge Function видає виклик (`issue_destructive_confirmation_plain`, лише `service_role`) і надсилає лист. Виконання — `execute_destructive_confirmation(id, code, link_token)` або, поки доставка пошти вимкнена (`private.app_config.destructive_email_delivery = false`), `execute_destructive_action(..., p_confirm_text)` з перевіркою введеної фрази проти поточної назви. Прапорець змінює лише `service_role` (`public.set_destructive_email_delivery`). Події `confirm_request`, `confirm_consume`, `confirm_fail` пишуться в `audit_log`. Прямі `DELETE`/`UPDATE deleted_at` на профілях, цілях з внесками та рахунках з рухом блокуються тригерами без наданого підтвердження.

## Монобанк

Детально — [MONOBANK.md](MONOBANK.md). Таблиці: `bank_connections` (підключення клієнта моно в бюджеті; статус, стан вебхука), `private.bank_connection_secrets` (id секрету у Vault, sha256 секрету URL вебхука, пауза між виписками), `bank_accounts` (картки й банки; привʼязка до `accounts`, унікальна на рахунок), `bank_import_jobs` (імпорт історії назад від `to_at` до `from_at`, курсор), `bank_items` (сирі операції; unique `(household_id, provider, external_id)`, звʼязок з транзакцією/переказом, `duplicate_of` + `review_status`). Транзакції з банку — `source = 'import'`, `idempotency_key = 'mono:<id>'`. RLS: читання — учасники (сирі операції — той, хто підключив, і власник), зміни — лише RPC.
