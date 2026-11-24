-- Фаза 8: аналітика (агрегати рахує БД), перемикач валют графіків за курсами НБУ, net worth у часі,
-- Realtime для всіх списків. Рішення — SPEC §13, п. 48–55.

-- Злотий: курс НБУ публікує, графіки можна показати й у PLN (рахунки в PLN теж можна вести).
insert into public.currencies (code, minor_units, name_uk) values ('PLN', 2, 'Польський злотий')
  on conflict (code) do nothing;

-- ---------- Курс для показу -----------------------------------------------------------------
-- Курс p_from → p_to на дату (НБУ, інакше ручний курс household); null — курсу немає.
create or replace function private.display_rate(p_household_id uuid, p_from char(3), p_to char(3), p_date date)
returns numeric
language sql
stable
set search_path = ''
as $$
  select case when p_from = p_to then 1::numeric
              else (select v.rate from private.valuation_rate(p_household_id, p_from, p_to, p_date) v limit 1)
         end;
$$;

-- ---------- Рядки аналітики ---------------------------------------------------------------------
-- Видимі користувачу (RLS: owner — усе, member — спільні й свої) транзакції періоду з фільтрами.
-- amount_minor — у валюті показу (p_currency, за замовчуванням базова): base_amount_minor,
-- перерахований за курсом на дату транзакції; null — курсу немає (рядок рахується в missing).
create or replace function private.analytics_rows(
  p_household_id uuid,
  p_from date,
  p_to date,
  p_currency char(3) default null,
  p_account_id uuid default null,
  p_category_ids uuid[] default null,
  p_user_id uuid default null,
  p_is_shared boolean default null
)
returns table (
  local_date date,
  type public.transaction_type,
  category_id uuid,
  merchant text,
  user_id uuid,
  amount_minor bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with hh as (
    select h.base_currency, coalesce(p_currency, h.base_currency) as target
      from public.households h where h.id = p_household_id
  ),
  tx as (
    select t.local_date, t.type, t.category_id, t.merchant, t.user_id, t.base_amount_minor
      from public.transactions t
     where t.household_id = p_household_id and t.deleted_at is null
       and t.local_date >= p_from and t.local_date < p_to
       and (p_account_id is null or t.account_id = p_account_id)
       and (p_category_ids is null or t.category_id = any (p_category_ids))
       and (p_user_id is null or t.user_id = p_user_id)
       and (p_is_shared is null or t.is_shared = p_is_shared)
  ),
  rates as (
    select d.local_date, private.display_rate(p_household_id, hh.base_currency, hh.target, d.local_date) as rate
      from (select distinct tx.local_date from tx) d cross join hh
  )
  select tx.local_date, tx.type, tx.category_id, tx.merchant, tx.user_id,
         case when hh.target = hh.base_currency then tx.base_amount_minor
              when r.rate is null then null
              else private.convert_minor(tx.base_amount_minor, r.rate, hh.base_currency, hh.target) end
    from tx
    cross join hh
    join rates r on r.local_date = tx.local_date;
$$;

-- Суми за кошиками: 'day' — день, 'month' — бюджетний місяць household (перший день місяця-ключа),
-- 'period' — увесь період (кошик = p_from).
create or replace function public.analytics_totals(
  p_household_id uuid,
  p_from date,
  p_to date,
  p_bucket text default 'period',
  p_currency char(3) default null,
  p_account_id uuid default null,
  p_category_ids uuid[] default null,
  p_user_id uuid default null,
  p_is_shared boolean default null
)
returns table (
  bucket date,
  type public.transaction_type,
  category_id uuid,
  total_minor bigint,
  tx_count bigint,
  missing_count bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_start smallint;
begin
  if p_bucket not in ('day', 'month', 'period') then
    raise exception 'Unknown bucket %', p_bucket using errcode = '22023';
  end if;
  if p_to <= p_from or p_to - p_from > 800 then
    raise exception 'Invalid period' using errcode = '22023';
  end if;
  select h.month_start_day into v_start from public.households h where h.id = p_household_id;
  return query
  select case p_bucket when 'day' then r.local_date
                       when 'month' then private.budget_month_of(r.local_date, v_start)
                       else p_from end,
         r.type, r.category_id,
         coalesce(sum(r.amount_minor), 0)::bigint,
         count(*) filter (where r.amount_minor is not null),
         count(*) filter (where r.amount_minor is null)
    from private.analytics_rows(p_household_id, p_from, p_to, p_currency, p_account_id,
                                p_category_ids, p_user_id, p_is_shared) r
   group by 1, 2, 3
   order by 1, 2, 3;
end;
$$;

-- Топ продавців (лише витрати) за період; назва — як в останньому записі.
create or replace function public.analytics_merchants(
  p_household_id uuid,
  p_from date,
  p_to date,
  p_currency char(3) default null,
  p_account_id uuid default null,
  p_category_ids uuid[] default null,
  p_user_id uuid default null,
  p_is_shared boolean default null,
  p_limit integer default 10
)
returns table (merchant text, total_minor bigint, tx_count bigint, missing_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select (array_agg(btrim(r.merchant) order by r.local_date desc))[1],
         coalesce(sum(r.amount_minor), 0)::bigint,
         count(*) filter (where r.amount_minor is not null),
         count(*) filter (where r.amount_minor is null)
    from private.analytics_rows(p_household_id, p_from, p_to, p_currency, p_account_id,
                                p_category_ids, p_user_id, p_is_shared) r
   where r.type = 'expense' and r.merchant is not null and btrim(r.merchant) <> ''
   group by lower(btrim(r.merchant))
   order by 2 desc, 3 desc, 1
   limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;

-- Net worth по рахунках на задані дати (кінець дня): баланс = початковий + транзакції + перекази
-- з local_date ≤ дати; вартість — у валюті показу за курсом на ту дату. Як і account_balances,
-- рахує всі записи household (баланси рахунків спільні), тому security definer з перевіркою членства.
create or replace function public.net_worth_series(
  p_household_id uuid,
  p_dates date[],
  p_currency char(3) default null
)
returns table (
  on_date date,
  account_id uuid,
  currency char(3),
  balance_minor bigint,
  value_minor bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_target char(3);
begin
  if not private.is_household_member(p_household_id) then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
  if coalesce(array_length(p_dates, 1), 0) > 60 then
    raise exception 'Too many dates' using errcode = '22023';
  end if;
  select coalesce(p_currency, h.base_currency) into v_target from public.households h where h.id = p_household_id;
  return query
  with d as (select distinct x as on_date from unnest(p_dates) x),
  bal as (
    select d.on_date, a.id as account_id, a.currency, a.sort_order, a.name,
           (a.opening_balance_minor
            + coalesce((select sum(case t.type when 'income' then t.amount_minor else -t.amount_minor end)
                          from public.transactions t
                         where t.household_id = a.household_id and t.account_id = a.id
                           and t.deleted_at is null and t.local_date <= d.on_date), 0)
            - coalesce((select sum(tr.from_amount_minor) from public.transfers tr
                         where tr.household_id = a.household_id and tr.from_account_id = a.id
                           and tr.deleted_at is null and tr.local_date <= d.on_date), 0)
            + coalesce((select sum(tr.to_amount_minor) from public.transfers tr
                         where tr.household_id = a.household_id and tr.to_account_id = a.id
                           and tr.deleted_at is null and tr.local_date <= d.on_date), 0))::bigint as balance_minor
      from d
      cross join public.accounts a
     where a.household_id = p_household_id and a.deleted_at is null
  )
  select b.on_date, b.account_id, b.currency, b.balance_minor,
         case when b.currency = v_target then b.balance_minor
              else (select private.convert_minor(b.balance_minor, r, b.currency, v_target)
                      from private.display_rate(p_household_id, b.currency, v_target, b.on_date) r
                     where r is not null) end
    from bal b
   order by b.on_date, b.sort_order, b.name;
end;
$$;

-- Валюти, у яких можна показати графіки: базова, валюти рахунків і ті, для яких є курс НБУ.
create or replace function public.analytics_currencies(p_household_id uuid)
returns table (code char(3))
language sql
stable
security invoker
set search_path = ''
as $$
  select h.base_currency from public.households h where h.id = p_household_id
  union
  select a.currency from public.accounts a where a.household_id = p_household_id and a.deleted_at is null
  union
  select r.base_currency from public.fx_rates r
   where r.source = 'nbu' and r.household_id is null and r.quote_currency = 'UAH'
     and r.rate_date >= current_date - 14
  union
  select 'UAH'::char(3)
   where exists (select 1 from public.fx_rates r where r.source = 'nbu' and r.household_id is null);
$$;

-- ---------- Гранти ------------------------------------------------------------------------------
revoke all on function private.display_rate(uuid, char, char, date) from public, anon;
grant execute on function private.display_rate(uuid, char, char, date) to authenticated;
revoke all on function private.analytics_rows(uuid, date, date, char, uuid, uuid[], uuid, boolean) from public, anon;
grant execute on function private.analytics_rows(uuid, date, date, char, uuid, uuid[], uuid, boolean) to authenticated;
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.analytics_totals(uuid, date, date, text, char, uuid, uuid[], uuid, boolean)',
    'public.analytics_merchants(uuid, date, date, char, uuid, uuid[], uuid, boolean, integer)',
    'public.net_worth_series(uuid, date[], char)',
    'public.analytics_currencies(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end;
$$;

-- ---------- Realtime -----------------------------------------------------------------------------
-- Зміни списків приходять у web через postgres_changes; Realtime сам перевіряє RLS (select-політики)
-- для кожного підписника, тож особисті записи інших учасників member не отримує.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach t in array array[
    'transactions', 'transfers', 'accounts', 'categories', 'budgets', 'budget_limits', 'goals',
    'goal_contributions', 'recurring_payments', 'recurring_occurrences', 'receipts', 'profiles',
    'households'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;
