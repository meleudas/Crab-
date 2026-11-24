-- Фаза 6: чеки (фото → vision-модель → позиції за категоріями → картка → «Зберегти»),
-- приватне сховище фото, дублікати, денний ліміт витрат на AI, тихі години й алерти лише при перетині порогу.
--
-- * Фото лежить у приватному бакеті Storage `receipts` за шляхом `<household_id>/<receipt_id>.<ext>`.
--   Доступ до обʼєкта = доступ до рядка receipts (RLS: owner бачить усе, member — спільні та свої).
-- * Один чек → кілька транзакцій: по одній на категорію позицій (confirm_receipt, атомарно).
--   Сума позицій має збігатися із сумою чека (допуск округлення: 1 коп. на позицію, макс. 10 коп.),
--   залишок округлення йде в найбільшу групу, тож сума транзакцій = сумі чека.
-- * Дублікати не блокуються: find_similar_receipts лише попереджає (той самий хеш фото або
--   той самий merchant + сума + дата серед збережених чеків).

-- ---------- Журнал AI і чернетки бота: нові значення ----------------------------------------
alter table public.llm_calls drop constraint llm_calls_purpose_check;
alter table public.llm_calls add constraint llm_calls_purpose_check
  check (purpose in ('parse_entry', 'transcribe', 'parse_receipt'));
alter table public.bot_drafts drop constraint bot_drafts_kind_check;
alter table public.bot_drafts add constraint bot_drafts_kind_check
  check (kind in ('transaction', 'transfer', 'receipt'));

-- ---------- Чеки ------------------------------------------------------------------------------
create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  is_shared boolean not null default true,
  status text not null default 'processing'
    check (status in ('processing', 'parsed', 'failed', 'saved', 'discarded')),
  storage_path text unique,
  -- sha256 файлу (hex): той самий файл удруге → попередження про дубль
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  mime_type text check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  source text not null default 'telegram' check (source in ('telegram', 'web')),
  merchant text check (char_length(merchant) <= 80),
  total_minor bigint check (total_minor > 0),
  currency char(3) check (currency ~ '^[A-Z]{3}$'),
  purchased_on date,
  fiscal_number text check (char_length(fiscal_number) <= 40),
  confidence numeric(3, 2) check (confidence between 0 and 1),
  -- поля «потребує уточнення»: merchant, date, total, items
  review text[] not null default '{}'
    check (review <@ array['merchant', 'date', 'total', 'items']::text[]),
  -- сирий результат моделі (для відладки й eval), без фото
  ocr_payload jsonb,
  account_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  saved_at timestamptz,
  unique (household_id, id),
  check (storage_path is null or starts_with(storage_path, household_id::text || '/' || id::text || '.')),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade,
  foreign key (household_id, account_id) references public.accounts (household_id, id)
);
create index receipts_household_created_idx on public.receipts (household_id, created_at desc);
create index receipts_hash_idx on public.receipts (household_id, image_hash);
create index receipts_details_idx on public.receipts (household_id, purchased_on, total_minor);
create trigger receipts_updated_at before update on public.receipts
  for each row execute function private.tg_set_updated_at();

create table public.receipt_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  receipt_id uuid not null,
  position smallint not null check (position between 1 and 200),
  name text not null check (char_length(name) between 1 and 120),
  quantity text check (char_length(quantity) <= 20),
  -- знижка — окремий відʼємний рядок
  amount_minor bigint not null check (amount_minor <> 0),
  category_id uuid,
  category_source text check (category_source in ('rule', 'ai', 'keywords', 'user')),
  needs_review boolean not null default false,
  unique (receipt_id, position),
  foreign key (household_id, receipt_id) references public.receipts (household_id, id) on delete cascade,
  foreign key (household_id, category_id) references public.categories (household_id, id)
);
create index receipt_items_receipt_idx on public.receipt_items (receipt_id, position);

alter table public.transactions add column receipt_id uuid;
alter table public.transactions add constraint transactions_receipt_fk
  foreign key (household_id, receipt_id) references public.receipts (household_id, id)
  on delete set null (receipt_id);
create index transactions_receipt_idx on public.transactions (receipt_id) where receipt_id is not null;

-- receipt_id ставить лише confirm_receipt (через локальне налаштування транзакції), без окремого
-- UPDATE — інакше /undo бачив би зайву дію.
create or replace function private.tg_transactions_receipt_id()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v text := current_setting('crab.receipt_id', true);
begin
  if new.source = 'receipt' and v is not null and v <> '' then
    new.receipt_id := v::uuid;
  end if;
  return new;
end;
$$;
create trigger transactions_receipt_id before insert on public.transactions
  for each row execute function private.tg_transactions_receipt_id();

alter table public.receipts enable row level security;
alter table public.receipt_items enable row level security;
revoke all on public.receipts from anon, authenticated;
revoke all on public.receipt_items from anon, authenticated;
grant select on public.receipts to authenticated;
grant insert (id, household_id, is_shared, storage_path, image_hash, mime_type, source) on public.receipts to authenticated;
grant update (status, is_shared, merchant, total_minor, currency, purchased_on, fiscal_number, confidence,
              review, ocr_payload, account_id, saved_at) on public.receipts to authenticated;
grant select, insert, delete on public.receipt_items to authenticated;
grant update (category_id, category_source) on public.receipt_items to authenticated;
grant all on public.receipts, public.receipt_items to service_role;

-- як transactions: owner бачить усе, member — спільні та свої
create policy receipts_select on public.receipts for select to authenticated
  using (private.is_household_member(household_id)
         and (is_shared or user_id = (select auth.uid()) or private.is_household_owner(household_id)));
create policy receipts_insert on public.receipts for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
-- змінює лише автор чека
create policy receipts_update on public.receipts for update to authenticated
  using (user_id = (select auth.uid()) and private.is_household_member(household_id))
  with check (user_id = (select auth.uid()));

create policy receipt_items_select on public.receipt_items for select to authenticated
  using (exists (select 1 from public.receipts r where r.id = receipt_id));
create policy receipt_items_write on public.receipt_items for insert to authenticated
  with check (exists (select 1 from public.receipts r where r.id = receipt_id and r.household_id = receipt_items.household_id
                        and r.user_id = (select auth.uid()) and r.status in ('processing', 'parsed', 'failed')));
create policy receipt_items_update on public.receipt_items for update to authenticated
  using (exists (select 1 from public.receipts r where r.id = receipt_id
                   and r.user_id = (select auth.uid()) and r.status in ('processing', 'parsed', 'failed')));
create policy receipt_items_delete on public.receipt_items for delete to authenticated
  using (exists (select 1 from public.receipts r where r.id = receipt_id
                   and r.user_id = (select auth.uid()) and r.status in ('processing', 'parsed', 'failed')));

-- ---------- Storage: приватний бакет `receipts` ----------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage schema is missing: bucket receipts not created';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('receipts', 'receipts', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

  -- читати фото може той, хто бачить рядок чека (RLS receipts застосовується в підзапиті)
  execute $p$create policy receipts_objects_select on storage.objects for select to authenticated
    using (bucket_id = 'receipts' and exists (
      select 1 from public.receipts r where r.storage_path = storage.objects.name))$p$;
  -- завантажити — лише автор, у шлях свого чека, поки чек обробляється
  execute $p$create policy receipts_objects_insert on storage.objects for insert to authenticated
    with check (bucket_id = 'receipts' and exists (
      select 1 from public.receipts r where r.storage_path = storage.objects.name
         and r.user_id = (select auth.uid()) and r.status = 'processing'))$p$;
  -- видалити — автор (скасований чек) або owner household
  execute $p$create policy receipts_objects_delete on storage.objects for delete to authenticated
    using (bucket_id = 'receipts' and exists (
      select 1 from public.receipts r where r.storage_path = storage.objects.name
         and (r.user_id = (select auth.uid()) or private.is_household_owner(r.household_id))))$p$;
end;
$$;

-- ---------- RPC чеків -------------------------------------------------------------------------
-- Новий чек (статус processing) зі шляхом для фото; далі клієнт вантажить файл у Storage.
create or replace function public.create_receipt(
  p_household_id uuid,
  p_image_hash text,
  p_mime_type text default 'image/jpeg',
  p_is_shared boolean default true,
  p_source text default 'telegram'
)
returns public.receipts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid := gen_random_uuid();
  v_ext text := case p_mime_type when 'image/png' then 'png' when 'image/webp' then 'webp' else 'jpg' end;
  result public.receipts;
begin
  insert into public.receipts (id, household_id, is_shared, storage_path, image_hash, mime_type, source)
  values (v_id, p_household_id, p_is_shared, p_household_id::text || '/' || v_id::text || '.' || v_ext,
          lower(p_image_hash), p_mime_type, p_source)
  returning * into result;
  return result;
end;
$$;

-- Результат розпізнавання: поля чека + позиції (замінюють попередні). p_items — масив
-- {name, quantity, amount_minor, category_id, category_source, needs_review}.
create or replace function public.set_receipt_parse(
  p_receipt_id uuid,
  p_status text,
  p_merchant text default null,
  p_total_minor bigint default null,
  p_currency text default null,
  p_purchased_on date default null,
  p_fiscal_number text default null,
  p_confidence numeric default null,
  p_review text[] default '{}',
  p_ocr_payload jsonb default null,
  p_items jsonb default '[]'::jsonb
)
returns public.receipts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.receipts;
begin
  if p_status not in ('parsed', 'failed') then
    raise exception 'Status must be parsed or failed' using errcode = '22023';
  end if;
  select * into r from public.receipts where id = p_receipt_id for update;
  if not found or r.user_id <> (select auth.uid()) then
    raise exception 'Receipt not found' using errcode = 'P0002';
  end if;
  if r.status not in ('processing', 'parsed', 'failed') then
    raise exception 'Receipt is already %', r.status using errcode = '22023', hint = 'receipt_closed';
  end if;
  delete from public.receipt_items where receipt_id = r.id;
  insert into public.receipt_items (household_id, receipt_id, position, name, quantity, amount_minor,
                                    category_id, category_source, needs_review)
  select r.household_id, r.id, x.ord::smallint, x.item->>'name', x.item->>'quantity',
         (x.item->>'amount_minor')::bigint, nullif(x.item->>'category_id', '')::uuid,
         x.item->>'category_source', coalesce((x.item->>'needs_review')::boolean, false)
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) with ordinality as x(item, ord);
  update public.receipts set status = p_status, merchant = p_merchant, total_minor = p_total_minor,
         currency = upper(p_currency), purchased_on = p_purchased_on, fiscal_number = p_fiscal_number,
         confidence = p_confidence, review = coalesce(p_review, '{}'), ocr_payload = p_ocr_payload
   where id = r.id
  returning * into r;
  return r;
end;
$$;

-- Схожі ЗБЕРЕЖЕНІ чеки (лише видимі мені): той самий файл або той самий merchant + сума + дата.
create or replace function public.find_similar_receipts(p_receipt_id uuid)
returns table (id uuid, merchant text, total_minor bigint, currency char(3), purchased_on date,
               saved_at timestamptz, match text)
language sql
stable
security invoker
set search_path = ''
as $$
  select o.id, o.merchant, o.total_minor, o.currency, o.purchased_on, o.saved_at,
         case when o.image_hash = r.image_hash then 'image' else 'details' end
    from public.receipts r
    join public.receipts o on o.household_id = r.household_id and o.id <> r.id and o.status = 'saved'
   where r.id = p_receipt_id
     and (o.image_hash = r.image_hash
          or (r.total_minor is not null and o.total_minor = r.total_minor
              and o.purchased_on = r.purchased_on
              and lower(coalesce(o.merchant, '')) = lower(coalesce(r.merchant, ''))))
   order by o.saved_at desc nulls last
   limit 5;
$$;

-- Зберегти чек: категорії позицій (p_items: [{id, category_id}]), рахунок, за потреби — виправлені
-- сума/дата/merchant. Створює по транзакції на кожну категорію (source = receipt). Ідемпотентно:
-- повторний виклик для збереженого чека повертає вже створені транзакції.
create or replace function public.confirm_receipt(
  p_receipt_id uuid,
  p_account_id uuid,
  p_items jsonb default '[]'::jsonb,
  p_total_minor bigint default null,
  p_purchased_on date default null,
  p_merchant text default null
)
returns setof public.transactions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.receipts;
  hh record;
  acc_currency char(3);
  v_total bigint;
  v_sum bigint;
  v_count integer;
  v_tol bigint;
  v_diff bigint;
  v_date date;
  v_merchant text;
  g record;
  t public.transactions;
begin
  select * into r from public.receipts where id = p_receipt_id;
  if not found then
    raise exception 'Receipt not found' using errcode = 'P0002';
  end if;
  if r.user_id = (select auth.uid()) then
    select * into r from public.receipts where id = p_receipt_id for update; -- серіалізуємо подвійне «Зберегти»
  end if;
  if r.status = 'saved' then
    return query select * from public.transactions x where x.receipt_id = r.id order by x.created_at, x.id;
    return;
  end if;
  if r.user_id <> (select auth.uid()) then
    raise exception 'Only the author can save this receipt' using errcode = '42501';
  end if;
  if r.status <> 'parsed' then
    raise exception 'Receipt is %', r.status using errcode = '22023', hint = 'receipt_closed';
  end if;

  -- категорії позицій від користувача
  update public.receipt_items i
     set category_id = nullif(x.item->>'category_id', '')::uuid,
         category_source = case when i.category_id is distinct from nullif(x.item->>'category_id', '')::uuid
                                then 'user' else i.category_source end
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as x(item)
   where i.receipt_id = r.id and i.id = (x.item->>'id')::uuid;
  if exists (
    select 1 from public.receipt_items i
      left join public.categories c on c.id = i.category_id and c.household_id = r.household_id
     where i.receipt_id = r.id and i.category_id is not null
       and (c.id is null or c.kind <> 'expense' or c.deleted_at is not null)
  ) then
    raise exception 'Item category must be an active expense category' using errcode = '22023', hint = 'category_kind';
  end if;

  select h.time_zone, h.base_currency into hh from public.households h where h.id = r.household_id;
  select a.currency into acc_currency from public.accounts a
   where a.id = p_account_id and a.household_id = r.household_id and a.deleted_at is null;
  if acc_currency is null then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  if acc_currency <> coalesce(r.currency, hh.base_currency) then
    raise exception 'Account currency % differs from receipt currency %', acc_currency, coalesce(r.currency, hh.base_currency)
      using errcode = '22023', hint = 'receipt_currency';
  end if;

  v_total := coalesce(p_total_minor, r.total_minor);
  select coalesce(sum(i.amount_minor), 0), count(*) into v_sum, v_count
    from public.receipt_items i where i.receipt_id = r.id;
  if v_total is null or v_total <= 0 then
    raise exception 'Receipt total is required' using errcode = '22023', hint = 'receipt_total';
  end if;
  if v_count = 0 then
    v_sum := v_total; -- без позицій — однією сумою
  end if;
  v_tol := least(10, greatest(1, v_count));
  v_diff := v_total - v_sum;
  if abs(v_diff) > v_tol then
    raise exception 'Items sum % does not match receipt total %', v_sum, v_total
      using errcode = '22023', hint = 'receipt_sum_mismatch';
  end if;
  v_date := coalesce(p_purchased_on, r.purchased_on, (now() at time zone hh.time_zone)::date);
  v_merchant := nullif(btrim(coalesce(p_merchant, r.merchant, '')), '');

  update public.receipts set total_minor = v_total, purchased_on = v_date, merchant = v_merchant,
         account_id = p_account_id, status = 'saved', saved_at = now()
   where id = r.id;

  -- групи за категорією; залишок округлення — у найбільшу групу
  if exists (
    with grp as (
      select sum(i.amount_minor) as amount, min(i.position) as first_pos
        from public.receipt_items i where i.receipt_id = r.id group by i.category_id),
    ranked as (select g0.*, row_number() over (order by g0.amount desc, g0.first_pos) as rn from grp g0)
    select 1 from ranked where amount + case when rn = 1 then v_diff else 0 end <= 0
  ) then
    raise exception 'Category group total must be positive' using errcode = '22023', hint = 'receipt_group_negative';
  end if;

  perform set_config('crab.receipt_id', r.id::text, true);
  for g in
    with grp as (
      select coalesce(i.category_id::text, 'none') as key, i.category_id, sum(i.amount_minor) as amount,
             min(i.position) as first_pos, left(string_agg(i.name, ', ' order by i.position), 300) as names
        from public.receipt_items i where i.receipt_id = r.id group by i.category_id
      union all
      select 'none', null::uuid, v_total, 1, null::text where v_count = 0),
    ranked as (select g0.*, row_number() over (order by g0.amount desc, g0.first_pos) as rn from grp g0)
    select key, category_id, amount + case when rn = 1 then v_diff else 0 end as amount, first_pos, names
      from ranked order by first_pos
  loop
    select * into t from public.create_transaction(
      p_household_id => r.household_id,
      p_account_id => p_account_id,
      p_type => 'expense',
      p_amount_minor => g.amount::bigint,
      p_occurred_at => (v_date + time '12:00') at time zone hh.time_zone,
      p_local_date => v_date,
      p_category_id => g.category_id,
      p_merchant => v_merchant,
      p_note => g.names,
      p_is_shared => r.is_shared,
      p_source => 'receipt',
      p_raw_input => null::text,
      p_idempotency_key => 'receipt:' || r.id::text || ':' || g.key);
    return next t;
  end loop;
  perform set_config('crab.receipt_id', '', true);
  return;
end;
$$;

-- Скасувати чек: незбережений — просто закрити; збережений — ще й видалити (soft) його транзакції.
-- Повертає storage_path, щоб клієнт прибрав фото.
create or replace function public.discard_receipt(p_receipt_id uuid)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.receipts;
begin
  select * into r from public.receipts where id = p_receipt_id;
  if not found or (r.user_id <> (select auth.uid()) and not private.is_household_owner(r.household_id)) then
    raise exception 'Receipt not found' using errcode = 'P0002';
  end if;
  if r.status = 'discarded' then
    return r.storage_path;
  end if;
  if r.user_id <> (select auth.uid()) then
    raise exception 'Only the author can discard this receipt' using errcode = '42501';
  end if;
  update public.transactions set deleted_at = now()
   where receipt_id = r.id and deleted_at is null;
  update public.receipts set status = 'discarded' where id = r.id;
  return r.storage_path;
end;
$$;

-- /undo бота: якщо остання дія — транзакція з чека, скасовуємо (або повертаємо) всі транзакції чека.
create or replace function public.undo_last_entry(p_household_id uuid)
returns table (entity_type text, entity_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.audit_log;
  rid uuid;
  latest public.audit_log;
  tx_id uuid;
begin
  if not private.is_household_member(p_household_id) then
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  select * into a from public.audit_log l
   where l.household_id = p_household_id and l.entity_type in ('transactions', 'transfers')
     and l.actor_user_id = (select auth.uid()) and l.created_at >= now() - private.undo_window()
   order by l.id desc limit 1;
  if not found then
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  if a.entity_type = 'transactions' then
    select t.receipt_id into rid from public.transactions t where t.id = a.entity_id;
    if rid is not null and a.action in ('insert', 'restore', 'soft_delete') then
      for tx_id in select t.id from public.transactions t where t.receipt_id = rid order by t.id loop
        select * into latest from public.audit_log l
         where l.entity_type = 'transactions' and l.entity_id = tx_id order by l.id desc limit 1;
        if found and latest.actor_user_id = (select auth.uid())
           and latest.created_at >= now() - private.undo_window()
           and (latest.action = a.action
                or (a.action in ('insert', 'restore') and latest.action in ('insert', 'restore'))) then
          perform private.undo_audit_entry(latest.id);
        end if;
      end loop;
      return query select 'receipts'::text, rid;
      return;
    end if;
    perform private.undo_audit_entry(a.id);
  else
    perform public.undo_transfer(a.entity_id);
  end if;
  return query select a.entity_type, a.entity_id;
end;
$$;

-- ---------- Денний ліміт витрат на AI (на household) ------------------------------------------
alter table public.households add column ai_daily_limit_usd numeric(8, 2) not null default 1.00
  check (ai_daily_limit_usd between 0 and 1000);

-- Витрачено на AI сьогодні (за днем household) усіма учасниками і ліміт. Кожен учасник бачить лише
-- суму, не чужі виклики.
create or replace function public.ai_usage_today(p_household_id uuid)
returns table (spent_usd numeric, limit_usd numeric, local_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tz text;
  lim numeric;
  d date;
begin
  if not private.is_household_member(p_household_id) and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Household not found' using errcode = 'P0002';
  end if;
  select h.time_zone, h.ai_daily_limit_usd into tz, lim from public.households h where h.id = p_household_id;
  d := (now() at time zone tz)::date;
  return query
    select coalesce(sum(c.cost_usd), 0)::numeric, lim, d
      from public.llm_calls c
     where c.household_id = p_household_id
       and c.created_at >= (d::timestamp at time zone tz)
       and c.created_at < ((d + 1)::timestamp at time zone tz);
end;
$$;

create or replace function public.set_ai_daily_limit(p_household_id uuid, p_limit_usd numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_household_owner(p_household_id) then
    raise exception 'Only the owner can change the AI limit' using errcode = '42501';
  end if;
  if p_limit_usd is null or p_limit_usd < 0 or p_limit_usd > 1000 then
    raise exception 'AI limit must be between 0 and 1000 USD' using errcode = '22023';
  end if;
  update public.households set ai_daily_limit_usd = round(p_limit_usd, 2) where id = p_household_id;
end;
$$;

-- ---------- Алерти: лише перетин порогу; тихі години ------------------------------------------
-- Рішення фази 6: алерт — тільки коли поріг перетнуто (кожен рівень раз на бюджетний місяць).
-- Обмеження «раз на день на бюджет» прибрано: перевищення в день попередження вже не губиться.
alter table public.budget_alerts drop constraint budget_alerts_budget_id_user_id_local_date_key;

-- bot_claim_jobs повертає ще й таймзону household (тихі години 22:00–08:00 за місцевим часом).
drop function public.bot_claim_jobs(text, integer);
create function public.bot_claim_jobs(p_kind text, p_limit integer default 20)
returns table (id bigint, household_id uuid, payload jsonb, attempts integer, time_zone text)
language sql
security definer
set search_path = ''
as $$
  with claimed as (
    update private.jobs j
       set status = 'running', attempts = j.attempts + 1, locked_at = now()
     where j.id in (
       select x.id from private.jobs x
        where x.kind = p_kind
          and ((x.status = 'pending' and x.available_at <= now())
            or (x.status = 'running' and x.locked_at < now() - interval '5 minutes'))
        order by x.id
        limit least(greatest(p_limit, 1), 100)
        for update skip locked)
    returning j.id, j.household_id, j.payload, j.attempts
  )
  select c.id, c.household_id, c.payload, c.attempts, h.time_zone
    from claimed c join public.households h on h.id = c.household_id;
$$;

-- Відкласти задачу (тихі години) без витрати спроби. Якщо на той самий ключ уже є свіжа задача —
-- стару закриваємо: свіжа однаково перевірить актуальний стан.
create or replace function public.bot_defer_job(p_job_id bigint, p_until timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j private.jobs;
begin
  select * into j from private.jobs where id = p_job_id for update;
  if not found then
    return;
  end if;
  if exists (select 1 from private.jobs o where o.dedupe_key = j.dedupe_key and o.status = 'pending' and o.id <> j.id) then
    update private.jobs set status = 'done', finished_at = now(), last_error = 'deferred: newer job'
     where id = j.id;
  else
    update private.jobs set status = 'pending', locked_at = null, available_at = p_until,
           attempts = greatest(j.attempts - 1, 0), last_error = null
     where id = j.id;
  end if;
end;
$$;

-- ---------- Гранти ----------------------------------------------------------------------------
revoke all on function private.tg_transactions_receipt_id() from public, anon, authenticated;
revoke all on function public.bot_claim_jobs(text, integer) from public, anon, authenticated;
revoke all on function public.bot_defer_job(bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.bot_claim_jobs(text, integer) to service_role;
grant execute on function public.bot_defer_job(bigint, timestamptz) to service_role;

revoke all on function public.create_receipt(uuid, text, text, boolean, text) from public, anon;
revoke all on function public.set_receipt_parse(uuid, text, text, bigint, text, date, text, numeric, text[], jsonb, jsonb) from public, anon;
revoke all on function public.find_similar_receipts(uuid) from public, anon;
revoke all on function public.confirm_receipt(uuid, uuid, jsonb, bigint, date, text) from public, anon;
revoke all on function public.discard_receipt(uuid) from public, anon;
revoke all on function public.undo_last_entry(uuid) from public, anon;
revoke all on function public.ai_usage_today(uuid) from public, anon;
revoke all on function public.set_ai_daily_limit(uuid, numeric) from public, anon;
grant execute on function public.create_receipt(uuid, text, text, boolean, text) to authenticated, service_role;
grant execute on function public.set_receipt_parse(uuid, text, text, bigint, text, date, text, numeric, text[], jsonb, jsonb) to authenticated, service_role;
grant execute on function public.find_similar_receipts(uuid) to authenticated, service_role;
grant execute on function public.confirm_receipt(uuid, uuid, jsonb, bigint, date, text) to authenticated, service_role;
grant execute on function public.discard_receipt(uuid) to authenticated, service_role;
grant execute on function public.undo_last_entry(uuid) to authenticated, service_role;
grant execute on function public.ai_usage_today(uuid) to authenticated, service_role;
grant execute on function public.set_ai_daily_limit(uuid, numeric) to authenticated, service_role;
