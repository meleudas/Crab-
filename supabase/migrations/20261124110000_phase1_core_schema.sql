-- =====================================================================================
-- Фаза 1: доменна схема (households, профілі, Telegram, рахунки, категорії, транзакції,
-- перекази, курси валют, аудит).
--
-- Наскрізні правила (SPEC §7):
--   * tenant = household: кожна доменна таблиця має household_id NOT NULL;
--   * зв'язки між сутностями одного household — складені FK (household_id, id), тож
--     транзакція фізично не може посилатися на рахунок/категорію іншого household;
--   * гроші — bigint у мінімальних одиницях + currency (FK на currencies);
--   * момент — timestamptz (UTC), групування — окрема колонка local_date date;
--   * soft delete — deleted_at; жорстке видалення — лише owner (див. RLS).
-- =====================================================================================

-- ---------- Енуми ---------------------------------------------------------------------
create type public.household_role as enum ('owner', 'member');
create type public.account_type as enum ('cash', 'card', 'bank', 'savings', 'debt');
create type public.category_kind as enum ('expense', 'income');
create type public.transaction_type as enum ('expense', 'income');
create type public.transaction_source as enum ('manual', 'telegram_text', 'receipt', 'import');
create type public.fx_rate_source as enum ('nbu', 'manual');
create type public.telegram_link_status as enum ('active', 'revoked');
create type public.audit_channel as enum ('web', 'telegram', 'assistant', 'system');

-- ---------- Валюти (довідник) ---------------------------------------------------------
-- Має збігатися з packages/core/src/money/currency.ts.
create table public.currencies (
  code char(3) primary key check (code ~ '^[A-Z]{3}$'),
  minor_units smallint not null check (minor_units between 0 and 4),
  name_uk text not null
);

insert into public.currencies (code, minor_units, name_uk) values
  ('UAH', 2, 'Українська гривня'),
  ('USD', 2, 'Долар США');

-- ---------- Службові функції ----------------------------------------------------------
create or replace function private.tg_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------- Households (tenant) -------------------------------------------------------
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  base_currency char(3) not null default 'UAH' references public.currencies (code),
  time_zone text not null default 'Europe/Kyiv',
  locale text not null default 'uk' check (locale in ('uk', 'en')),
  month_start_day smallint not null default 1 check (month_start_day between 1 and 28),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

comment on table public.households is
  'Tenant. Білінг (план/підписка) у майбутньому вішається сюди окремою таблицею з FK на households.id.';
comment on column public.households.time_zone is
  'IANA-таймзона. Зміна НЕ перераховує local_date існуючих транзакцій.';

create or replace function private.tg_households_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.time_zone) then
    raise exception 'Unknown time zone: %', new.time_zone using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.base_currency is distinct from old.base_currency
     and (exists (select 1 from public.transactions t where t.household_id = new.id)
          or exists (select 1 from public.transfers t where t.household_id = new.id)) then
    raise exception 'Base currency cannot be changed once the household has transactions'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

-- ---------- Profiles (членство user ↔ household) --------------------------------------
create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.household_role not null default 'member',
  display_name text not null check (char_length(btrim(display_name)) between 1 and 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, user_id)
);

create index profiles_user_id_idx on public.profiles (user_id);

-- ---------- Запрошення в household ----------------------------------------------------
create table public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  -- Зберігаємо лише sha256 токена; сам токен бачить тільки той, хто його створив.
  token_hash bytea not null unique,
  role public.household_role not null default 'member' check (role = 'member'),
  created_by uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_by uuid references auth.users (id) on delete set null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check ((accepted_by is null) = (accepted_at is null))
);

create index household_invites_household_idx on public.household_invites (household_id);

-- ---------- Telegram ------------------------------------------------------------------
create table public.telegram_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  household_id uuid not null,
  telegram_user_id bigint not null check (telegram_user_id > 0),
  telegram_username text,
  status public.telegram_link_status not null default 'active',
  verified_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Бот пише в household, членом якого є користувач.
  foreign key (household_id, user_id) references public.profiles (household_id, user_id)
    on delete cascade,
  check ((status = 'revoked') = (revoked_at is not null))
);

-- Один Telegram-акаунт ↔ один app-користувач (серед активних прив'язок).
create unique index telegram_links_active_tg_uidx
  on public.telegram_links (telegram_user_id) where status = 'active';
create unique index telegram_links_active_user_uidx
  on public.telegram_links (user_id) where status = 'active';
create index telegram_links_household_idx on public.telegram_links (household_id);

-- Одноразові токени для deep-link прив'язки (TTL 10 хв). Доступ — тільки через RPC.
create table public.telegram_link_tokens (
  token_hash bytea primary key,
  user_id uuid not null,
  household_id uuid not null,
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id)
    on delete cascade,
  check (expires_at > created_at and expires_at <= created_at + interval '10 minutes')
);

create index telegram_link_tokens_user_idx on public.telegram_link_tokens (user_id);

-- ---------- Accounts ------------------------------------------------------------------
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 64),
  type public.account_type not null,
  currency char(3) not null references public.currencies (code),
  opening_balance_minor bigint not null default 0,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (household_id, id)
);

create unique index accounts_name_uidx
  on public.accounts (household_id, lower(name)) where deleted_at is null;

-- ---------- Categories ----------------------------------------------------------------
-- Системні категорії копіюються в кожен household при створенні (is_system = true),
-- тому всі категорії household-scoped і RLS однаковий для всіх рядків.
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  parent_id uuid,
  kind public.category_kind not null default 'expense',
  name text not null check (char_length(btrim(name)) between 1 and 64),
  icon text check (icon is null or char_length(icon) <= 16),
  is_system boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (household_id, id),
  foreign key (household_id, parent_id) references public.categories (household_id, id)
    on delete cascade,
  check (parent_id is null or parent_id <> id)
);

create unique index categories_name_uidx
  on public.categories (household_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name))
  where deleted_at is null;
create index categories_parent_idx on public.categories (household_id, parent_id);

-- Максимум 2 рівні; підкатегорія має той самий kind, що й батьківська.
create or replace function private.tg_categories_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent record;
begin
  if new.parent_id is not null then
    select c.parent_id, c.kind into parent
      from public.categories c
     where c.id = new.parent_id and c.household_id = new.household_id;
    if parent.parent_id is not null then
      raise exception 'Categories support only two levels' using errcode = '23514';
    end if;
    if parent.kind <> new.kind then
      raise exception 'Subcategory kind must match parent kind' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.kind <> old.kind
     and exists (select 1 from public.categories c where c.parent_id = new.id) then
    raise exception 'Cannot change kind of a category with subcategories' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- ---------- FX rates ------------------------------------------------------------------
-- rate = скільки одиниць quote за 1 одиницю base (мажорні одиниці), як у core FxRateSnapshot.
-- numeric(20,10): НБУ публікує курси з ≤ 6 знаками, але обернені курси (USD за 1 UAH ≈ 0.0242…)
-- потребують більше; 10 знаків після коми з запасом покривають обидва напрями і вкладаються
-- в ліміт core (≤ 12 знаків). 10 цілих розрядів — для слабких валют у майбутньому.
-- household_id IS NULL → глобальний курс (НБУ, пише лише сервер); інакше — ручний курс household.
create table public.fx_rates (
  id uuid primary key default gen_random_uuid(),
  household_id uuid references public.households (id) on delete cascade,
  base_currency char(3) not null references public.currencies (code),
  quote_currency char(3) not null references public.currencies (code),
  rate numeric(20, 10) not null check (rate > 0),
  rate_date date not null,
  source public.fx_rate_source not null,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  check (base_currency <> quote_currency),
  check ((source = 'nbu') = (household_id is null))
);

create unique index fx_rates_uidx
  on public.fx_rates (base_currency, quote_currency, rate_date, source, household_id) nulls not distinct;
create index fx_rates_household_idx on public.fx_rates (household_id) where household_id is not null;

-- ---------- Transfers -----------------------------------------------------------------
-- Переказ — окрема сутність, НЕ дохід і НЕ витрата: він не потрапляє в transactions,
-- тому статистика витрат його не бачить, а баланси враховують (view account_balances).
create table public.transfers (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  from_account_id uuid not null,
  to_account_id uuid not null,
  from_amount_minor bigint not null check (from_amount_minor > 0),
  to_amount_minor bigint not null check (to_amount_minor > 0),
  -- Для переказу між валютами: курс (to за 1 from) і його джерело.
  fx_rate numeric(20, 10) check (fx_rate > 0),
  fx_rate_source public.fx_rate_source,
  occurred_at timestamptz not null default now(),
  local_date date not null,
  note text check (note is null or char_length(note) <= 500),
  source public.transaction_source not null default 'manual',
  raw_input text check (raw_input is null or char_length(raw_input) <= 2000),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 200),
  user_id uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (household_id, id),
  foreign key (household_id, from_account_id) references public.accounts (household_id, id),
  foreign key (household_id, to_account_id) references public.accounts (household_id, id),
  check (from_account_id <> to_account_id),
  check ((fx_rate is null) = (fx_rate_source is null))
);

create unique index transfers_idempotency_uidx
  on public.transfers (household_id, idempotency_key) where idempotency_key is not null;
create index transfers_period_idx on public.transfers (household_id, local_date) where deleted_at is null;
create index transfers_from_idx on public.transfers (household_id, from_account_id) where deleted_at is null;
create index transfers_to_idx on public.transfers (household_id, to_account_id) where deleted_at is null;

-- ---------- Transactions --------------------------------------------------------------
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  account_id uuid not null,
  type public.transaction_type not null,
  -- Сума завжди > 0; знак визначає type (expense зменшує баланс, income збільшує).
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null references public.currencies (code),
  -- Сума в базовій валюті household на дату транзакції (знімок; не перераховується).
  base_amount_minor bigint not null check (base_amount_minor > 0),
  fx_rate numeric(20, 10) check (fx_rate > 0),
  fx_rate_source public.fx_rate_source,
  fx_rate_date date,
  occurred_at timestamptz not null default now(),
  local_date date not null,
  category_id uuid,
  merchant text check (merchant is null or char_length(merchant) <= 200),
  note text check (note is null or char_length(note) <= 500),
  is_shared boolean not null default true,
  source public.transaction_source not null default 'manual',
  raw_input text check (raw_input is null or char_length(raw_input) <= 2000),
  -- Ідемпотентність (наприклад, `tg:<update_id>`): повторна доставка не створює дубль.
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) <= 200),
  -- receipt_id з'явиться у фазі 6 разом з таблицею receipts.
  user_id uuid not null default auth.uid() references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (household_id, id),
  foreign key (household_id, account_id) references public.accounts (household_id, id),
  foreign key (household_id, category_id) references public.categories (household_id, id),
  check ((fx_rate is null) = (fx_rate_source is null)),
  check ((fx_rate is null) = (fx_rate_date is null))
);

create unique index transactions_idempotency_uidx
  on public.transactions (household_id, idempotency_key) where idempotency_key is not null;
-- Основний запит: витрати household за період по категоріях (index-only scan по сумах).
create index transactions_period_category_idx
  on public.transactions (household_id, type, local_date, category_id)
  include (base_amount_minor, is_shared, user_id)
  where deleted_at is null;
create index transactions_account_idx
  on public.transactions (household_id, account_id) where deleted_at is null;
create index transactions_occurred_idx
  on public.transactions (household_id, occurred_at desc) where deleted_at is null;

-- Інваріанти, що залежать від інших рядків: валюта = валюта рахунку, kind категорії = type,
-- FX-знімок обов'язковий для валюти ≠ базової, local_date за замовчуванням — у таймзоні household.
create or replace function private.tg_transactions_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  hh record;
  acc_currency char(3);
  cat_kind public.category_kind;
begin
  -- Тригер виконується з правами викликача: якщо household/рахунок/категорію не видно через
  -- RLS, перевірки пропускаються, а запис відхиляє RLS-політика або FK. Так помилки
  -- валідації не розкривають чужих даних.
  select h.base_currency, h.time_zone into hh from public.households h where h.id = new.household_id;
  if hh.time_zone is null then
    return new;
  end if;
  select a.currency into acc_currency
    from public.accounts a where a.id = new.account_id and a.household_id = new.household_id;

  if acc_currency is not null then
    if new.currency is null then
      new.currency := acc_currency;
    elsif new.currency <> acc_currency then
      raise exception 'Transaction currency % does not match account currency %', new.currency, acc_currency
        using errcode = '23514';
    end if;
  end if;

  if new.local_date is null or (tg_op = 'UPDATE' and new.occurred_at is distinct from old.occurred_at
                                and new.local_date is not distinct from old.local_date) then
    new.local_date := (new.occurred_at at time zone hh.time_zone)::date;
  end if;

  if new.currency is null then
    return new; -- NOT NULL відхилить
  elsif new.currency = hh.base_currency then
    if new.fx_rate is not null then
      raise exception 'FX rate must be empty for base-currency transactions' using errcode = '23514';
    end if;
    if new.base_amount_minor is null then
      new.base_amount_minor := new.amount_minor;
    elsif new.base_amount_minor <> new.amount_minor then
      raise exception 'base_amount_minor must equal amount_minor in base currency' using errcode = '23514';
    end if;
  elsif new.fx_rate is null or new.base_amount_minor is null then
    raise exception 'FX snapshot (fx_rate, fx_rate_source, fx_rate_date, base_amount_minor) is required for % in a % household',
      new.currency, hh.base_currency using errcode = '23514';
  end if;

  if new.category_id is not null then
    select c.kind into cat_kind from public.categories c
     where c.id = new.category_id and c.household_id = new.household_id;
    if cat_kind is not null and cat_kind::text <> new.type::text then
      raise exception 'Category kind % does not match transaction type %', cat_kind, new.type
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create or replace function private.tg_transfers_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  tz text;
  from_currency char(3);
  to_currency char(3);
begin
  -- Як і для транзакцій: невидимі через RLS рядки → перевірки пропускаються, відхиляє RLS/FK.
  select h.time_zone into tz from public.households h where h.id = new.household_id;
  if tz is null then
    return new;
  end if;
  select a.currency into from_currency from public.accounts a
   where a.id = new.from_account_id and a.household_id = new.household_id;
  select a.currency into to_currency from public.accounts a
   where a.id = new.to_account_id and a.household_id = new.household_id;

  if new.local_date is null or (tg_op = 'UPDATE' and new.occurred_at is distinct from old.occurred_at
                                and new.local_date is not distinct from old.local_date) then
    new.local_date := (new.occurred_at at time zone tz)::date;
  end if;

  if from_currency is null or to_currency is null then
    return new;
  elsif from_currency = to_currency then
    if new.to_amount_minor is null then new.to_amount_minor := new.from_amount_minor; end if;
    if new.to_amount_minor <> new.from_amount_minor or new.fx_rate is not null then
      raise exception 'Same-currency transfer must have equal amounts and no FX rate' using errcode = '23514';
    end if;
  elsif new.fx_rate is null or new.to_amount_minor is null then
    raise exception 'Cross-currency transfer (% → %) requires fx_rate and to_amount_minor', from_currency, to_currency
      using errcode = '23514';
  end if;
  return new;
end;
$$;

-- ---------- Audit log -----------------------------------------------------------------
create table public.audit_log (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  actor_user_id uuid references auth.users (id) on delete set null,
  channel public.audit_channel not null,
  action text not null check (action in ('insert', 'update', 'delete', 'soft_delete', 'restore')),
  entity_type text not null,
  entity_id uuid not null,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);

create index audit_log_household_idx on public.audit_log (household_id, created_at desc);
create index audit_log_entity_idx on public.audit_log (entity_type, entity_id);

-- Канал береться з `set local app.channel = 'telegram'` (бот/сервер), інакше web/system.
create or replace function private.tg_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec jsonb;
  old_rec jsonb;
  act text;
  hid uuid;
  ch text;
begin
  if tg_op = 'DELETE' then
    old_rec := to_jsonb(old);
  elsif tg_op = 'UPDATE' then
    old_rec := to_jsonb(old);
    rec := to_jsonb(new);
  else
    rec := to_jsonb(new);
  end if;

  act := lower(tg_op);
  if tg_op = 'UPDATE' and rec ? 'deleted_at' then
    if old_rec ->> 'deleted_at' is null and rec ->> 'deleted_at' is not null then
      act := 'soft_delete';
    elsif old_rec ->> 'deleted_at' is not null and rec ->> 'deleted_at' is null then
      act := 'restore';
    end if;
  end if;

  if tg_table_name = 'households' then
    hid := coalesce(rec, old_rec) ->> 'id';
    -- Видалення household каскадно видаляє і його аудит; логувати нікуди.
    if tg_op = 'DELETE' then return old; end if;
  else
    hid := coalesce(rec, old_rec) ->> 'household_id';
    -- Під час каскадного видалення household рядка вже немає.
    if tg_op = 'DELETE' and not exists (select 1 from public.households h where h.id = hid) then
      return old;
    end if;
  end if;

  ch := nullif(current_setting('app.channel', true), '');
  if ch is null or ch not in ('web', 'telegram', 'assistant', 'system') then
    ch := case when auth.uid() is null then 'system' else 'web' end;
  end if;

  insert into public.audit_log (household_id, actor_user_id, channel, action, entity_type, entity_id, before, after)
  values (hid, auth.uid(), ch::public.audit_channel, act, tg_table_name,
          (coalesce(rec, old_rec) ->> 'id')::uuid, old_rec, rec);

  return coalesce(new, old);
end;
$$;

-- ---------- Тригери -------------------------------------------------------------------
create trigger households_validate before insert or update on public.households
  for each row execute function private.tg_households_validate();
create trigger categories_validate before insert or update on public.categories
  for each row execute function private.tg_categories_validate();
create trigger transactions_validate before insert or update on public.transactions
  for each row execute function private.tg_transactions_validate();
create trigger transfers_validate before insert or update on public.transfers
  for each row execute function private.tg_transfers_validate();

do $$
declare
  t text;
begin
  foreach t in array array['households', 'profiles', 'telegram_links', 'accounts', 'categories',
                           'transactions', 'transfers'] loop
    execute format('create trigger %I before update on public.%I for each row execute function private.tg_set_updated_at()',
                   t || '_updated_at', t);
  end loop;
  foreach t in array array['households', 'profiles', 'accounts', 'categories', 'transactions',
                           'transfers', 'telegram_links'] loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.tg_audit()',
                   t || '_audit', t);
  end loop;
end;
$$;

-- ---------- Баланси -------------------------------------------------------------------
-- Баланс = початковий + доходи − витрати − вихідні перекази + вхідні перекази (без soft-deleted).
-- Рахується по ВСІХ транзакціях рахунку (включно з особистими транзакціями іншого учасника,
-- яких він може не бачити через RLS), інакше баланс «плив би» залежно від того, хто дивиться.
-- Тому це security definer функція з явною перевіркою членства (визначена в міграції RLS).
