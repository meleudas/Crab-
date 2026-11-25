-- =====================================================================================
-- Монобанк: підключення особистого API (токен у Vault), вебхук, імпорт історії, дублікати.
--
-- Модель:
--   * bank_connections — підключення (одне на клієнта моно в бюджеті); токен НЕ тут, а у Vault
--     (private.bank_connection_secrets.token_secret_id), разом із sha256 секрету URL вебхука;
--   * bank_accounts — картки й банки моно, кожна може бути привʼязана до рахунку Crabs;
--   * bank_items — сирі операції моно (ідемпотентність: unique (household, provider, external_id)),
--     звʼязок із транзакцією/переказом і позначка «можливий дубль» для перевірки користувачем;
--   * bank_import_jobs — фоновий імпорт історії вікнами ≤ 31 доби, 1 запит/60 с на токен.
-- Доступ: бачать учасники бюджету (сирі операції — лише той, хто підключив, і власник);
-- змінюють — лише RPC (той, хто підключив, або власник бюджету). Edge Function `monobank`
-- працює через service_role-RPC, токен назовні не віддається.
-- =====================================================================================

create table public.bank_connections (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null default 'monobank' check (provider in ('monobank')),
  external_client_id text not null check (char_length(external_client_id) between 1 and 100),
  client_name text check (client_name is null or char_length(client_name) <= 200),
  status text not null default 'pending'
    check (status in ('pending', 'active', 'error', 'disconnected')),
  webhook_status text not null default 'none' check (webhook_status in ('none', 'active', 'error')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  last_event_at timestamptz,
  connected_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id),
  unique (household_id, provider, external_client_id),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id)
    on delete cascade
);

-- Секрети підключення: лише id секрету у Vault і sha256 секрету з URL вебхука.
create table private.bank_connection_secrets (
  connection_id uuid primary key references public.bank_connections (id) on delete cascade,
  token_secret_id uuid not null,
  webhook_secret_hash bytea unique,
  -- 1 запит виписки на 60 с на токен (обмеження моно)
  next_statement_at timestamptz not null default now()
);

create table public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  connection_id uuid not null,
  external_id text not null check (char_length(external_id) between 1 and 100),
  kind text not null check (kind in ('card', 'jar')),
  title text not null check (char_length(title) between 1 and 200),
  currency char(3) references public.currencies (code),
  currency_numeric integer not null,
  masked_pan text check (masked_pan is null or char_length(masked_pan) <= 40),
  iban text check (iban is null or char_length(iban) <= 40),
  card_type text check (card_type is null or char_length(card_type) <= 40),
  balance_minor bigint,
  account_id uuid,
  import_enabled boolean not null default false,
  -- рахунок створено з моно: початковий баланс = баланс моно мінус імпортована історія
  adjust_opening boolean not null default false,
  is_shared boolean not null default true,
  linked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id),
  unique (connection_id, external_id),
  foreign key (household_id, connection_id) references public.bank_connections (household_id, id)
    on delete cascade,
  foreign key (household_id, account_id) references public.accounts (household_id, id)
);
-- один рахунок Crabs — щонайбільше одна картка/банка (інакше операції рахувались би двічі)
create unique index bank_accounts_account_uidx on public.bank_accounts (account_id)
  where account_id is not null;

create table public.bank_import_jobs (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  connection_id uuid not null,
  bank_account_id uuid not null,
  from_at timestamptz not null,
  to_at timestamptz not null,
  -- імпорт іде від to_at назад до from_at; cursor_at — до якого моменту вже імпортовано
  cursor_at timestamptz not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'error', 'cancelled')),
  imported integer not null default 0,
  attempts integer not null default 0,
  error text check (error is null or char_length(error) <= 500),
  next_run_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  check (from_at < to_at),
  foreign key (household_id, connection_id) references public.bank_connections (household_id, id)
    on delete cascade,
  foreign key (household_id, bank_account_id) references public.bank_accounts (household_id, id)
    on delete cascade
);
create index bank_import_jobs_due_idx on public.bank_import_jobs (next_run_at)
  where status in ('queued', 'running');
create index bank_import_jobs_connection_idx on public.bank_import_jobs (connection_id);

create table public.bank_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  provider text not null default 'monobank' check (provider in ('monobank')),
  connection_id uuid not null,
  bank_account_id uuid not null,
  external_id text not null check (char_length(external_id) between 1 and 100),
  occurred_at timestamptz not null,
  amount_minor bigint not null,
  currency char(3),
  operation_amount_minor bigint,
  operation_currency text,
  hold boolean not null default false,
  balance_minor bigint,
  mcc integer,
  description text check (description is null or char_length(description) <= 500),
  comment text check (comment is null or char_length(comment) <= 500),
  status text not null default 'imported' check (status in ('imported', 'transfer', 'skipped', 'error')),
  error text check (error is null or char_length(error) <= 500),
  transaction_id uuid references public.transactions (id) on delete set null,
  transfer_id uuid references public.transfers (id) on delete set null,
  duplicate_of uuid references public.transactions (id) on delete set null,
  review_status text not null default 'none' check (review_status in ('none', 'pending', 'kept', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, provider, external_id),
  foreign key (household_id, connection_id) references public.bank_connections (household_id, id)
    on delete cascade,
  foreign key (household_id, bank_account_id) references public.bank_accounts (household_id, id)
    on delete cascade
);
create index bank_items_pairing_idx on public.bank_items (connection_id, occurred_at)
  where transfer_id is null;
create index bank_items_review_idx on public.bank_items (household_id) where review_status = 'pending';
create index bank_items_transaction_idx on public.bank_items (transaction_id);
create index bank_items_duplicate_idx on public.bank_items (duplicate_of);

do $$
declare
  t text;
begin
  foreach t in array array['bank_connections', 'bank_accounts', 'bank_import_jobs', 'bank_items'] loop
    execute format('create trigger %I before update on public.%I for each row execute function private.tg_set_updated_at()',
                   t || '_updated_at', t);
  end loop;
  -- аудит: підключення/відключення і привʼязка рахунків (операції аудитуються як транзакції)
  foreach t in array array['bank_connections', 'bank_accounts'] loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.tg_audit()',
                   t || '_audit', t);
  end loop;
end;
$$;

-- Видалення рядка секретів (відключення, вихід із бюджету, видалення бюджету) → видалити токен з Vault.
create or replace function private.tg_bank_secret_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets s where s.id = old.token_secret_id;
  return old;
end;
$$;
create trigger bank_connection_secrets_cleanup after delete on private.bank_connection_secrets
  for each row execute function private.tg_bank_secret_cleanup();

-- ---------- RLS ----------------------------------------------------------------------
alter table public.bank_connections enable row level security;
alter table public.bank_accounts enable row level security;
alter table public.bank_import_jobs enable row level security;
alter table public.bank_items enable row level security;
alter table private.bank_connection_secrets enable row level security;

revoke all on public.bank_connections, public.bank_accounts, public.bank_import_jobs, public.bank_items
  from anon, authenticated;
revoke all on private.bank_connection_secrets from public, anon, authenticated, service_role;
grant select on public.bank_connections, public.bank_accounts, public.bank_import_jobs, public.bank_items
  to authenticated;
grant all on public.bank_connections, public.bank_accounts, public.bank_import_jobs, public.bank_items
  to service_role;

create policy bank_connections_select on public.bank_connections for select to authenticated
  using (private.is_household_member(household_id));
create policy bank_accounts_select on public.bank_accounts for select to authenticated
  using (private.is_household_member(household_id));
create policy bank_import_jobs_select on public.bank_import_jobs for select to authenticated
  using (private.is_household_member(household_id));
-- сирі операції (суми, описи) — лише той, хто підключив, і власник бюджету
create policy bank_items_select on public.bank_items for select to authenticated
  using (private.is_household_member(household_id)
         and (private.is_household_owner(household_id)
              or exists (select 1 from public.bank_connections c
                          where c.id = connection_id and c.user_id = (select auth.uid()))));

-- ---------- Масовий імпорт не будить перевірку лімітів за минулі місяці -------------------
create or replace function private.tg_enqueue_budget_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type <> 'expense' or new.deleted_at is not null then
    return null;
  end if;
  if coalesce(current_setting('app.bulk_import', true), '') = 'on' then
    return null; -- імпорт історії з банку: старі операції не мають слати алерти лімітів
  end if;
  if tg_op = 'UPDATE'
     and old.deleted_at is null
     and old.type = new.type
     and old.base_amount_minor >= new.base_amount_minor
     and old.category_id is not distinct from new.category_id
     and old.local_date = new.local_date
     and old.is_shared = new.is_shared then
    return null; -- витрачене не могло зрости
  end if;
  insert into private.jobs (kind, household_id, payload, dedupe_key)
  values ('budget_check', new.household_id, jsonb_build_object('local_date', new.local_date),
          'budget_check:' || new.household_id || ':' || new.local_date)
  on conflict (dedupe_key) where status = 'pending' do nothing;
  return null;
end;
$$;

-- ---------- Хелпери -------------------------------------------------------------------
-- Керувати підключенням може той, хто підключив, або власник бюджету.
create or replace function private.bank_can_manage(p_connection_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.bank_connections c
     where c.id = p_connection_id
       and private.is_household_member(c.household_id)
       and (c.user_id = (select auth.uid()) or private.is_household_owner(c.household_id))
  );
$$;

create or replace function public.bank_can_manage(p_connection_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.bank_can_manage(p_connection_id);
$$;

-- Категорія для операції банку: правило користувача (merchant_rules) → MCC-підказка з ядра
-- (шлях «Батьківська/Підкатегорія» серед системних категорій) → без категорії.
create or replace function private.bank_pick_category(
  p_household_id uuid,
  p_user_id uuid,
  p_type public.transaction_type,
  p_description text,
  p_path jsonb
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_desc text := lower(btrim(coalesce(p_description, '')));
  v_id uuid;
begin
  if v_desc <> '' then
    select r.category_id into v_id
      from public.merchant_rules r
      join public.categories c on c.id = r.category_id and c.household_id = r.household_id
     where r.household_id = p_household_id and r.user_id = p_user_id
       and c.deleted_at is null and c.kind::text = p_type::text
       and (v_desc = r.pattern or position(r.pattern in v_desc) > 0)
     order by (v_desc = r.pattern) desc, char_length(r.pattern) desc
     limit 1;
    if v_id is not null then
      return v_id;
    end if;
  end if;
  if p_path is null or jsonb_typeof(p_path) <> 'array' or jsonb_array_length(p_path) = 0 then
    return null;
  end if;
  if jsonb_array_length(p_path) = 1 then
    select c.id into v_id from public.categories c
     where c.household_id = p_household_id and c.parent_id is null and c.deleted_at is null
       and c.kind::text = p_type::text and c.name = p_path ->> 0
     order by c.is_system desc limit 1;
  else
    select c.id into v_id from public.categories c
      join public.categories p on p.id = c.parent_id and p.household_id = c.household_id
     where c.household_id = p_household_id and c.deleted_at is null and p.deleted_at is null
       and c.kind::text = p_type::text and p.name = p_path ->> 0 and c.name = p_path ->> 1
     order by c.is_system desc limit 1;
    if v_id is null then -- підкатегорію видалили/перейменували — беремо батьківську
      select c.id into v_id from public.categories c
       where c.household_id = p_household_id and c.parent_id is null and c.deleted_at is null
         and c.kind::text = p_type::text and c.name = p_path ->> 0
       order by c.is_system desc limit 1;
    end if;
  end if;
  return v_id;
end;
$$;

-- Головна логіка: записати пачку операцій моно для однієї картки/банки.
-- Елемент p_items (нормалізує ядро, packages/core/src/bank): { id, time, amount (знакова сума
-- в мінімальних одиницях валюти рахунку), operation_amount, operation_currency, hold, balance,
-- mcc, description, comment, category_path }.
-- Ідемпотентно: повтор того самого id лише оновлює hold/balance.
create or replace function private.bank_ingest(p_bank_account_id uuid, p_items jsonb, p_historical boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ba public.bank_accounts;
  conn public.bank_connections;
  acc record;
  hh record;
  it jsonb;
  v_ext text;
  v_amt bigint;
  v_abs bigint;
  v_occ timestamptz;
  v_type public.transaction_type;
  v_cat uuid;
  v_rate numeric;
  v_src public.fx_rate_source;
  v_rate_date date;
  v_base bigint;
  v_op bigint;
  v_tx public.transactions;
  v_dup uuid;
  v_pair record;
  v_transfer uuid;
  v_delta bigint := 0;
  v_latest_balance bigint;
  v_latest_at timestamptz;
  n_inserted integer := 0;
  n_transfers integer := 0;
  n_duplicates integer := 0;
  n_existing integer := 0;
  n_skipped integer := 0;
  n_errors integer := 0;
begin
  select * into ba from public.bank_accounts b where b.id = p_bank_account_id for update;
  if not found then
    raise exception 'Bank account not found' using errcode = 'P0002';
  end if;
  select * into conn from public.bank_connections c where c.id = ba.connection_id;
  select a.id, a.currency, a.deleted_at into acc from public.accounts a where a.id = ba.account_id;
  select h.base_currency, h.time_zone into hh from public.households h where h.id = ba.household_id;
  perform set_config('app.channel', 'system', true);
  perform set_config('app.bulk_import', case when p_historical then 'on' else 'off' end, true);

  for it in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_ext := nullif(it ->> 'id', '');
    if v_ext is null or it ->> 'time' is null or it ->> 'amount' is null then
      n_skipped := n_skipped + 1;
      continue;
    end if;
    v_amt := (it ->> 'amount')::bigint;
    v_occ := (it ->> 'time')::timestamptz;

    if v_latest_at is null or v_occ > v_latest_at then
      v_latest_at := v_occ;
      v_latest_balance := (it ->> 'balance')::bigint;
    end if;

    if exists (select 1 from public.bank_items b
                where b.household_id = ba.household_id and b.provider = 'monobank' and b.external_id = v_ext) then
      update public.bank_items b
         set hold = coalesce((it ->> 'hold')::boolean, b.hold),
             balance_minor = coalesce((it ->> 'balance')::bigint, b.balance_minor)
       where b.household_id = ba.household_id and b.provider = 'monobank' and b.external_id = v_ext
         and (b.hold is distinct from coalesce((it ->> 'hold')::boolean, b.hold)
              or b.balance_minor is distinct from coalesce((it ->> 'balance')::bigint, b.balance_minor));
      n_existing := n_existing + 1;
      continue;
    end if;

    -- операції, що вже враховані в поточному балансі моно, зменшують початковий баланс
    if p_historical and ba.adjust_opening and ba.linked_at is not null and v_occ < ba.linked_at then
      v_delta := v_delta - v_amt;
    end if;

    if v_amt = 0 or acc.id is null or acc.deleted_at is not null or not ba.import_enabled then
      insert into public.bank_items (household_id, connection_id, bank_account_id, external_id, occurred_at,
             amount_minor, currency, operation_amount_minor, operation_currency, hold, balance_minor, mcc,
             description, comment, status)
      values (ba.household_id, ba.connection_id, ba.id, v_ext, v_occ, v_amt, ba.currency,
              (it ->> 'operation_amount')::bigint, it ->> 'operation_currency',
              coalesce((it ->> 'hold')::boolean, false), (it ->> 'balance')::bigint, (it ->> 'mcc')::integer,
              left(it ->> 'description', 500), left(it ->> 'comment', 500), 'skipped');
      n_skipped := n_skipped + 1;
      continue;
    end if;

    v_abs := abs(v_amt);
    v_type := case when v_amt < 0 then 'expense' else 'income' end;

    -- переказ між власними картками/банками цього ж підключення: зустрічна операція з тією
    -- самою сумою протягом 2 хвилин → один переказ замість витрати й доходу
    select b.id, b.external_id, b.transaction_id, b.occurred_at, b2.account_id into v_pair
      from public.bank_items b
      join public.bank_accounts b2 on b2.id = b.bank_account_id
      join public.accounts a2 on a2.id = b2.account_id and a2.deleted_at is null
     where b.connection_id = ba.connection_id and b.bank_account_id <> ba.id
       and b.amount_minor = -v_amt and b.currency = acc.currency
       and b.status = 'imported' and b.transfer_id is null and b.transaction_id is not null
       and b.occurred_at between v_occ - interval '2 minutes' and v_occ + interval '2 minutes'
       and b2.account_id <> acc.id
     order by abs(extract(epoch from b.occurred_at - v_occ)), b.created_at
     limit 1
     for update of b;

    if v_pair.id is not null then
      begin
        update public.transactions t set deleted_at = now()
         where t.id = v_pair.transaction_id and t.deleted_at is null;
        insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor,
               to_amount_minor, occurred_at, note, source, idempotency_key, user_id)
        values (ba.household_id,
                case when v_amt < 0 then acc.id else v_pair.account_id end,
                case when v_amt < 0 then v_pair.account_id else acc.id end,
                v_abs, v_abs, least(v_occ, v_pair.occurred_at),
                left(nullif(btrim(it ->> 'description'), ''), 500), 'import',
                'mono:' || least(v_ext, v_pair.external_id) || '+' || greatest(v_ext, v_pair.external_id),
                conn.user_id)
        returning id into v_transfer;
        update public.bank_items b
           set transfer_id = v_transfer, transaction_id = null, status = 'transfer',
               duplicate_of = null, review_status = 'none'
         where b.id = v_pair.id;
        insert into public.bank_items (household_id, connection_id, bank_account_id, external_id, occurred_at,
               amount_minor, currency, operation_amount_minor, operation_currency, hold, balance_minor, mcc,
               description, comment, status, transfer_id)
        values (ba.household_id, ba.connection_id, ba.id, v_ext, v_occ, v_amt, acc.currency,
                (it ->> 'operation_amount')::bigint, it ->> 'operation_currency',
                coalesce((it ->> 'hold')::boolean, false), (it ->> 'balance')::bigint, (it ->> 'mcc')::integer,
                left(it ->> 'description', 500), left(it ->> 'comment', 500), 'transfer', v_transfer);
        n_transfers := n_transfers + 1;
        continue;
      exception when others then
        -- не вийшло звести в переказ (наприклад, констрейнт) — записуємо як звичайну операцію
        null;
      end;
    end if;

    begin
      v_cat := private.bank_pick_category(ba.household_id, conn.user_id, v_type, it ->> 'description',
                                          it -> 'category_path');
      v_rate := null; v_src := null; v_rate_date := null; v_base := null;
      if acc.currency <> hh.base_currency then
        v_rate_date := (v_occ at time zone hh.time_zone)::date;
        v_op := abs((it ->> 'operation_amount')::bigint);
        if it ->> 'operation_currency' = hh.base_currency and v_op > 0 then
          -- моно знає точну суму в базовій валюті (покупка в гривнях з валютної картки)
          v_base := v_op;
          v_rate := private.rate_from_amounts(v_abs, v_op, acc.currency, hh.base_currency);
          v_src := 'manual';
        else
          select r.rate, r.source into v_rate, v_src
            from private.find_fx_rate(ba.household_id, acc.currency, hh.base_currency, v_rate_date) r;
          if v_rate is null then
            raise exception 'fx_rate_missing' using errcode = 'P0002';
          end if;
          v_base := private.convert_minor(v_abs, v_rate, acc.currency, hh.base_currency);
        end if;
        v_base := greatest(v_base, 1);
      end if;

      insert into public.transactions (household_id, account_id, type, amount_minor, currency,
             base_amount_minor, fx_rate, fx_rate_source, fx_rate_date, occurred_at, category_id,
             merchant, note, is_shared, source, idempotency_key, user_id)
      values (ba.household_id, acc.id, v_type, v_abs, acc.currency, v_base, v_rate, v_src,
              case when v_rate is null then null else v_rate_date end, v_occ, v_cat,
              left(nullif(btrim(it ->> 'description'), ''), 200), left(nullif(btrim(it ->> 'comment'), ''), 500),
              ba.is_shared, 'import', 'mono:' || v_ext, conn.user_id)
      on conflict (household_id, idempotency_key) where idempotency_key is not null do nothing
      returning * into v_tx;
      if v_tx.id is null then
        select * into v_tx from public.transactions t
         where t.household_id = ba.household_id and t.idempotency_key = 'mono:' || v_ext;
      end if;

      -- можливий дубль: та сама сума й тип на цьому ж рахунку ±1 день, внесена вручну/з чека
      select t.id into v_dup
        from public.transactions t
       where t.household_id = ba.household_id and t.account_id = acc.id and t.type = v_type
         and t.amount_minor = v_abs and t.deleted_at is null and t.id <> v_tx.id
         and (t.idempotency_key is null or t.idempotency_key not like 'mono:%')
         and t.local_date between v_tx.local_date - 1 and v_tx.local_date + 1
         and not exists (select 1 from public.bank_items b where b.duplicate_of = t.id)
       order by abs(t.local_date - v_tx.local_date), t.created_at
       limit 1;

      insert into public.bank_items (household_id, connection_id, bank_account_id, external_id, occurred_at,
             amount_minor, currency, operation_amount_minor, operation_currency, hold, balance_minor, mcc,
             description, comment, status, transaction_id, duplicate_of, review_status)
      values (ba.household_id, ba.connection_id, ba.id, v_ext, v_occ, v_amt, acc.currency,
              (it ->> 'operation_amount')::bigint, it ->> 'operation_currency',
              coalesce((it ->> 'hold')::boolean, false), (it ->> 'balance')::bigint, (it ->> 'mcc')::integer,
              left(it ->> 'description', 500), left(it ->> 'comment', 500), 'imported', v_tx.id,
              v_dup, case when v_dup is null then 'none' else 'pending' end);
      n_inserted := n_inserted + 1;
      if v_dup is not null then
        n_duplicates := n_duplicates + 1;
      end if;
    exception when others then
      insert into public.bank_items (household_id, connection_id, bank_account_id, external_id, occurred_at,
             amount_minor, currency, operation_amount_minor, operation_currency, hold, balance_minor, mcc,
             description, comment, status, error)
      values (ba.household_id, ba.connection_id, ba.id, v_ext, v_occ, v_amt, acc.currency,
              (it ->> 'operation_amount')::bigint, it ->> 'operation_currency',
              coalesce((it ->> 'hold')::boolean, false), (it ->> 'balance')::bigint, (it ->> 'mcc')::integer,
              left(it ->> 'description', 500), left(it ->> 'comment', 500), 'error', left(sqlerrm, 500))
      on conflict (household_id, provider, external_id) do nothing;
      n_errors := n_errors + 1;
    end;
  end loop;

  if v_delta <> 0 and acc.id is not null then
    update public.accounts a set opening_balance_minor = a.opening_balance_minor + v_delta where a.id = acc.id;
  end if;
  if not p_historical and v_latest_balance is not null then
    update public.bank_accounts b set balance_minor = v_latest_balance where b.id = ba.id;
  end if;
  perform set_config('app.bulk_import', 'off', true);

  return jsonb_build_object('inserted', n_inserted, 'transfers', n_transfers, 'duplicates', n_duplicates,
                            'existing', n_existing, 'skipped', n_skipped, 'errors', n_errors);
end;
$$;

-- ---------- RPC для Edge Function (service_role) ---------------------------------------
-- Підключити/перепідключити клієнта моно: токен → Vault, рахунки → bank_accounts.
-- p_client (нормалізує ядро): { clientId, name, accounts: [{ externalId, kind, title, currency,
--   currencyNumeric, maskedPan, iban, cardType, balanceMinor }] }
create or replace function public.monobank_upsert_connection(
  p_user_id uuid,
  p_household_id uuid,
  p_token text,
  p_client jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.bank_connections;
  v_secret uuid;
  a jsonb;
  v_client_id text := nullif(btrim(p_client ->> 'clientId'), '');
  v_exists boolean;
begin
  if not exists (select 1 from public.profiles p join public.households h on h.id = p.household_id
                  where p.household_id = p_household_id and p.user_id = p_user_id and h.deleted_at is null) then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
  if v_client_id is null or p_token is null or char_length(p_token) not between 20 and 200 then
    raise exception 'Invalid monobank client' using errcode = '22023';
  end if;

  select * into v_conn from public.bank_connections c
   where c.household_id = p_household_id and c.provider = 'monobank' and c.external_client_id = v_client_id
   for update;
  v_exists := found;
  if v_exists and v_conn.status <> 'disconnected' and v_conn.user_id <> p_user_id
     and not exists (select 1 from public.profiles p where p.household_id = p_household_id
                      and p.user_id = p_user_id and p.role = 'owner') then
    raise exception 'This monobank client is connected by another member' using errcode = '42501';
  end if;

  perform set_config('app.channel', 'web', true);
  if not v_exists then
    insert into public.bank_connections (household_id, user_id, external_client_id, client_name, status)
    values (p_household_id, p_user_id, v_client_id, left(p_client ->> 'name', 200), 'pending')
    returning * into v_conn;
  else
    update public.bank_connections c
       set user_id = p_user_id, client_name = left(p_client ->> 'name', 200),
           status = case when c.status = 'disconnected' then 'pending' else c.status end,
           disconnected_at = null, last_error = null
     where c.id = v_conn.id
    returning * into v_conn;
  end if;

  select s.token_secret_id into v_secret from private.bank_connection_secrets s where s.connection_id = v_conn.id;
  if v_secret is null then
    v_secret := vault.create_secret(p_token, 'crab_mono_token_' || v_conn.id::text,
                                    'Monobank personal token (Crabs bank connection)');
    insert into private.bank_connection_secrets (connection_id, token_secret_id) values (v_conn.id, v_secret);
  else
    perform vault.update_secret(v_secret, p_token);
  end if;

  for a in select value from jsonb_array_elements(coalesce(p_client -> 'accounts', '[]'::jsonb)) loop
    insert into public.bank_accounts (household_id, connection_id, external_id, kind, title, currency,
           currency_numeric, masked_pan, iban, card_type, balance_minor)
    values (p_household_id, v_conn.id, a ->> 'externalId', a ->> 'kind', left(a ->> 'title', 200),
            (select c.code from public.currencies c where c.code = a ->> 'currency'),
            (a ->> 'currencyNumeric')::integer, left(a ->> 'maskedPan', 40), left(a ->> 'iban', 40),
            left(a ->> 'cardType', 40), (a ->> 'balanceMinor')::bigint)
    on conflict (connection_id, external_id) do update
      set title = excluded.title, currency = excluded.currency, currency_numeric = excluded.currency_numeric,
          masked_pan = excluded.masked_pan, iban = excluded.iban, card_type = excluded.card_type,
          balance_minor = excluded.balance_minor;
  end loop;
  return v_conn.id;
end;
$$;

-- Токен підключення (лише для Edge Function, лише активних/очікуючих підключень).
create or replace function public.monobank_connection_token(p_connection_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  select d.decrypted_secret into v_token
    from private.bank_connection_secrets s
    join public.bank_connections c on c.id = s.connection_id and c.status <> 'disconnected'
    join vault.decrypted_secrets d on d.id = s.token_secret_id
   where s.connection_id = p_connection_id;
  return v_token;
end;
$$;

-- Новий секрет URL вебхука (зберігається лише sha256) і стан реєстрації в моно.
create or replace function public.monobank_set_webhook(
  p_connection_id uuid,
  p_secret text,
  p_status text,
  p_error text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status not in ('none', 'active', 'error') then
    raise exception 'Invalid webhook status' using errcode = '22023';
  end if;
  if p_secret is not null then
    update private.bank_connection_secrets s
       set webhook_secret_hash = sha256(convert_to(p_secret, 'UTF8'))
     where s.connection_id = p_connection_id;
  end if;
  perform set_config('app.channel', 'system', true);
  update public.bank_connections c
     set webhook_status = p_status, last_error = left(p_error, 500)
   where c.id = p_connection_id and c.status <> 'disconnected';
end;
$$;

-- Подія вебхука: { account, statementItem } (нормалізований елемент). Повертає результат.
create or replace function public.monobank_webhook(p_secret text, p_account text, p_item jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn uuid;
  v_ba uuid;
  r jsonb;
begin
  select s.connection_id into v_conn
    from private.bank_connection_secrets s
    join public.bank_connections c on c.id = s.connection_id and c.status in ('active', 'error')
   where s.webhook_secret_hash = sha256(convert_to(coalesce(p_secret, ''), 'UTF8'));
  if v_conn is null then
    return jsonb_build_object('status', 'unknown_hook');
  end if;
  update public.bank_connections c set last_event_at = now() where c.id = v_conn;
  select b.id into v_ba from public.bank_accounts b where b.connection_id = v_conn and b.external_id = p_account;
  if v_ba is null then
    return jsonb_build_object('status', 'unknown_account');
  end if;
  r := private.bank_ingest(v_ba, jsonb_build_array(p_item), false);
  return r || jsonb_build_object('status', 'ok');
end;
$$;

-- Забрати кроки імпорту: щонайбільше один на підключення, з урахуванням 60 с між виписками.
-- p_interval_sec — пауза між виписками одного токена (моно: 60 с; інтеграційні тести ставлять 0).
create or replace function public.monobank_claim_imports(p_limit integer default 5, p_interval_sec integer default 61)
returns table (job_id uuid, connection_id uuid, account_external_id text, from_at timestamptz,
               cursor_at timestamptz, token text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  j record;
begin
  for j in
    select distinct on (x.connection_id) x.id, x.connection_id
      from public.bank_import_jobs x
      join public.bank_connections c on c.id = x.connection_id and c.status = 'active'
      join private.bank_connection_secrets s on s.connection_id = x.connection_id
     where (x.status = 'queued' or (x.status = 'running' and x.updated_at < now() - interval '5 minutes'))
       and x.next_run_at <= now() and s.next_statement_at <= now()
     order by x.connection_id, x.created_at
     limit least(greatest(p_limit, 1), 20)
  loop
    update private.bank_connection_secrets s
       set next_statement_at = now() + make_interval(secs => greatest(coalesce(p_interval_sec, 61), 0))
     where s.connection_id = j.connection_id;
    update public.bank_import_jobs x set status = 'running', attempts = x.attempts + 1 where x.id = j.id;
    return query
      select x.id, x.connection_id, b.external_id, x.from_at, x.cursor_at,
             (select d.decrypted_secret from private.bank_connection_secrets s
                join vault.decrypted_secrets d on d.id = s.token_secret_id
               where s.connection_id = x.connection_id)
        from public.bank_import_jobs x
        join public.bank_accounts b on b.id = x.bank_account_id
       where x.id = j.id;
  end loop;
end;
$$;

-- Результат кроку імпорту: записати операції вікна і зсунути курсор (або відкласти після помилки).
create or replace function public.monobank_import_step(
  p_job_id uuid,
  p_items jsonb,
  p_cursor_at timestamptz,
  p_done boolean,
  p_error text default null,
  p_retry_after_sec integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.bank_import_jobs;
  r jsonb := '{}'::jsonb;
begin
  select * into j from public.bank_import_jobs x where x.id = p_job_id for update;
  if not found or j.status not in ('running', 'queued') then
    return jsonb_build_object('status', 'ignored');
  end if;
  if p_error is not null then
    if p_retry_after_sec is not null then
      -- 429 від моно: це не помилка, просто чекаємо
      update public.bank_import_jobs x
         set status = 'queued', attempts = greatest(x.attempts - 1, 0),
             next_run_at = now() + make_interval(secs => greatest(p_retry_after_sec, 60))
       where x.id = j.id;
      update private.bank_connection_secrets s
         set next_statement_at = now() + make_interval(secs => greatest(p_retry_after_sec, 60))
       where s.connection_id = j.connection_id;
      return jsonb_build_object('status', 'rate_limited');
    end if;
    update public.bank_import_jobs x
       set status = case when x.attempts >= 5 then 'error' else 'queued' end,
           error = left(p_error, 500),
           next_run_at = now() + make_interval(mins => least(power(2, x.attempts)::integer, 60)),
           finished_at = case when x.attempts >= 5 then now() else null end
     where x.id = j.id;
    return jsonb_build_object('status', 'error');
  end if;

  r := private.bank_ingest(j.bank_account_id, coalesce(p_items, '[]'::jsonb), true);
  update public.bank_import_jobs x
     set cursor_at = greatest(least(p_cursor_at, x.cursor_at), x.from_at),
         imported = x.imported + coalesce((r ->> 'inserted')::integer, 0) + coalesce((r ->> 'transfers')::integer, 0),
         status = case when p_done or p_cursor_at <= x.from_at then 'done' else 'queued' end,
         finished_at = case when p_done or p_cursor_at <= x.from_at then now() else null end,
         attempts = 0, error = null, next_run_at = now()
   where x.id = j.id;
  return r || jsonb_build_object('status', 'ok');
end;
$$;

-- ---------- RPC користувача ------------------------------------------------------------
-- Привʼязати картки/банки: p_mappings = [{ bank_account_id, mode: 'skip'|'link'|'create',
-- account_id?, name?, is_shared? }], p_import_months — глибина історії (0, 1, 3, 6, 12).
create or replace function public.configure_bank_connection(
  p_connection_id uuid,
  p_mappings jsonb,
  p_import_months integer default 3
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.bank_connections;
  m jsonb;
  ba public.bank_accounts;
  v_mode text;
  v_acc uuid;
  v_acc_currency char(3);
  v_name text;
  v_enabled integer := 0;
  v_jobs integer := 0;
  v_now timestamptz := now();
begin
  if not private.bank_can_manage(p_connection_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_import_months is null or p_import_months not in (0, 1, 3, 6, 12) then
    raise exception 'Import depth must be 0, 1, 3, 6 or 12 months' using errcode = '22023';
  end if;
  select * into v_conn from public.bank_connections c where c.id = p_connection_id for update;
  if v_conn.status = 'disconnected' then
    raise exception 'Connection is disconnected' using errcode = '22023';
  end if;

  for m in select value from jsonb_array_elements(coalesce(p_mappings, '[]'::jsonb)) loop
    select * into ba from public.bank_accounts b
     where b.id = (m ->> 'bank_account_id')::uuid and b.connection_id = p_connection_id for update;
    if not found then
      raise exception 'Bank account not found' using errcode = 'P0002';
    end if;
    v_mode := coalesce(m ->> 'mode', 'skip');

    if v_mode = 'skip' then
      update public.bank_accounts b set import_enabled = false where b.id = ba.id;
      update public.bank_import_jobs x set status = 'cancelled', finished_at = now()
       where x.bank_account_id = ba.id and x.status in ('queued', 'running');
      continue;
    elsif v_mode not in ('link', 'create') then
      raise exception 'Invalid mapping mode %', v_mode using errcode = '22023';
    end if;
    if ba.currency is null then
      raise exception 'Currency % is not supported', ba.currency_numeric using errcode = '22023',
        hint = 'bank_currency_unsupported';
    end if;

    if v_mode = 'link' then
      v_acc := (m ->> 'account_id')::uuid;
      select a.currency into v_acc_currency from public.accounts a
       where a.id = v_acc and a.household_id = v_conn.household_id and a.deleted_at is null;
      if v_acc_currency is null then
        raise exception 'Account not found' using errcode = 'P0002';
      end if;
      if v_acc_currency <> ba.currency then
        raise exception 'Account currency % does not match card currency %', v_acc_currency, ba.currency
          using errcode = '22023', hint = 'bank_currency_mismatch';
      end if;
      if exists (select 1 from public.bank_accounts b where b.account_id = v_acc and b.id <> ba.id) then
        raise exception 'Account is already linked to another card' using errcode = '23505',
          hint = 'bank_account_already_linked';
      end if;
      update public.bank_accounts b
         set account_id = v_acc, import_enabled = true,
             adjust_opening = case when b.account_id = v_acc then b.adjust_opening else false end,
             is_shared = coalesce((m ->> 'is_shared')::boolean, b.is_shared),
             linked_at = case when b.account_id = v_acc and b.linked_at is not null then b.linked_at else v_now end
       where b.id = ba.id;
    else
      v_name := nullif(btrim(coalesce(m ->> 'name', '')), '');
      v_name := left(coalesce(v_name, ba.title), 64);
      if exists (select 1 from public.accounts a where a.household_id = v_conn.household_id
                  and lower(a.name) = lower(v_name) and a.deleted_at is null) then
        v_name := left(v_name, 58) || ' (моно)';
      end if;
      insert into public.accounts (household_id, name, type, currency, opening_balance_minor, created_by)
      values (v_conn.household_id, v_name, (case when ba.kind = 'jar' then 'savings' else 'card' end)::public.account_type,
              ba.currency, coalesce(ba.balance_minor, 0), (select auth.uid()))
      returning id into v_acc;
      update public.bank_accounts b
         set account_id = v_acc, import_enabled = true, adjust_opening = true, linked_at = v_now,
             is_shared = coalesce((m ->> 'is_shared')::boolean, b.is_shared)
       where b.id = ba.id;
    end if;
    v_enabled := v_enabled + 1;

    if p_import_months > 0 and not exists (
      select 1 from public.bank_import_jobs x where x.bank_account_id = ba.id and x.status <> 'cancelled'
    ) then
      insert into public.bank_import_jobs (household_id, connection_id, bank_account_id, from_at, to_at, cursor_at)
      select v_conn.household_id, p_connection_id, ba.id,
             v_now - make_interval(months => p_import_months), b.linked_at, b.linked_at
        from public.bank_accounts b where b.id = ba.id;
      v_jobs := v_jobs + 1;
    end if;
  end loop;

  update public.bank_connections c
     set status = 'active', connected_at = coalesce(c.connected_at, v_now), last_error = null
   where c.id = p_connection_id;
  return jsonb_build_object('enabled', v_enabled, 'jobs', v_jobs);
end;
$$;

-- Відключити: токен видаляється з Vault, нові операції не приходять, імпортовані лишаються.
create or replace function public.disconnect_bank_connection(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.bank_can_manage(p_connection_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  delete from private.bank_connection_secrets s where s.connection_id = p_connection_id;
  update public.bank_import_jobs x set status = 'cancelled', finished_at = now()
   where x.connection_id = p_connection_id and x.status in ('queued', 'running');
  update public.bank_accounts b set import_enabled = false where b.connection_id = p_connection_id;
  update public.bank_connections c
     set status = 'disconnected', webhook_status = 'none', disconnected_at = now()
   where c.id = p_connection_id;
end;
$$;

-- Можливий дубль: 'keep' — залишити обидві; 'drop_bank' — прибрати операцію з банку;
-- 'drop_other' — прибрати внесену вручну/з чека (soft delete, можна відновити).
create or replace function public.resolve_bank_duplicate(p_item_id uuid, p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b public.bank_items;
  v_target uuid;
  v_tx record;
begin
  select * into b from public.bank_items i where i.id = p_item_id for update;
  if not found or not private.is_household_member(b.household_id)
     or not (private.is_household_owner(b.household_id)
             or exists (select 1 from public.bank_connections c
                         where c.id = b.connection_id and c.user_id = (select auth.uid()))) then
    raise exception 'Not found' using errcode = 'P0002';
  end if;
  if b.review_status <> 'pending' then
    raise exception 'Nothing to review' using errcode = '22023';
  end if;
  if p_action = 'keep' then
    update public.bank_items i set review_status = 'kept' where i.id = b.id;
    return;
  elsif p_action = 'drop_bank' then
    v_target := b.transaction_id;
  elsif p_action = 'drop_other' then
    v_target := b.duplicate_of;
  else
    raise exception 'Invalid action' using errcode = '22023';
  end if;
  select t.id, t.user_id, t.is_shared into v_tx from public.transactions t where t.id = v_target;
  if v_tx.id is not null then
    if not (v_tx.is_shared or v_tx.user_id = (select auth.uid()) or private.is_household_owner(b.household_id)) then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
    perform set_config('app.channel', 'web', true);
    update public.transactions t set deleted_at = now() where t.id = v_tx.id and t.deleted_at is null;
  end if;
  update public.bank_items i set review_status = 'resolved' where i.id = b.id;
end;
$$;

-- ---------- Розклад: будити Edge Function, коли є кроки імпорту ------------------------------
-- URL і секрет — у Vault (`crab_monobank_cron_url`, `crab_monobank_cron_secret`, див. docs/BOT.md).
create or replace function private.kick_monobank()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (
    select 1 from public.bank_import_jobs x
      join private.bank_connection_secrets s on s.connection_id = x.connection_id
     where x.status in ('queued', 'running') and x.next_run_at <= now() and s.next_statement_at <= now()
  ) then
    return;
  end if;
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_url
      using 'crab_monobank_cron_url';
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_secret
      using 'crab_monobank_cron_secret';
  exception when others then
    return;
  end;
  if v_url is null or v_secret is null then
    return;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 30000)'
    using v_url, '{}'::jsonb,
          jsonb_build_object('content-type', 'application/json', 'x-crab-cron-secret', v_secret);
end;
$$;

-- ---------- Гранти ---------------------------------------------------------------------
revoke all on function private.tg_bank_secret_cleanup() from public, anon, authenticated;
revoke all on function private.bank_can_manage(uuid) from public, anon;
grant execute on function private.bank_can_manage(uuid) to authenticated;
revoke all on function private.bank_pick_category(uuid, uuid, public.transaction_type, text, jsonb) from public, anon, authenticated;
revoke all on function private.bank_ingest(uuid, jsonb, boolean) from public, anon, authenticated;
revoke all on function private.kick_monobank() from public, anon, authenticated;

revoke all on function public.monobank_upsert_connection(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.monobank_connection_token(uuid) from public, anon, authenticated;
revoke all on function public.monobank_set_webhook(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.monobank_webhook(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.monobank_claim_imports(integer, integer) from public, anon, authenticated;
revoke all on function public.monobank_import_step(uuid, jsonb, timestamptz, boolean, text, integer) from public, anon, authenticated;
grant execute on function public.monobank_upsert_connection(uuid, uuid, text, jsonb) to service_role;
grant execute on function public.monobank_connection_token(uuid) to service_role;
grant execute on function public.monobank_set_webhook(uuid, text, text, text) to service_role;
grant execute on function public.monobank_webhook(text, text, jsonb) to service_role;
grant execute on function public.monobank_claim_imports(integer, integer) to service_role;
grant execute on function public.monobank_import_step(uuid, jsonb, timestamptz, boolean, text, integer) to service_role;

revoke all on function public.bank_can_manage(uuid) from public, anon;
revoke all on function public.configure_bank_connection(uuid, jsonb, integer) from public, anon;
revoke all on function public.disconnect_bank_connection(uuid) from public, anon;
revoke all on function public.resolve_bank_duplicate(uuid, text) from public, anon;
grant execute on function public.bank_can_manage(uuid) to authenticated, service_role;
grant execute on function public.configure_bank_connection(uuid, jsonb, integer) to authenticated;
grant execute on function public.disconnect_bank_connection(uuid) to authenticated;
grant execute on function public.resolve_bank_duplicate(uuid, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('kick-monobank', '* * * * *', $job$select private.kick_monobank()$job$);
  end if;
end;
$$;

-- Realtime: прогрес імпорту й нові операції без перезавантаження сторінки.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.bank_import_jobs;
  end if;
end;
$$;
