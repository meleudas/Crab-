-- Фаза 4: ліміти бюджетів по місяцях з історією; бюджетами керують усі учасники.
--
-- Рішення (SPEC §13, 24.11.2026):
--   * бюджети задають і змінюють усі учасники household (у фазі 3 — лише owner);
--   * ліміт зберігається на бюджетний місяць (budget_limits). Місяць без власного запису
--     успадковує ліміт найближчого попереднього місяця, тож «за замовчуванням — як минулого місяця»;
--   * перенесення залишку (rollover) немає;
--   * витрачене для учасника — лише з видимих йому транзакцій (як і раніше, security invoker).
--
-- Місяць позначається першим днем місяця-мітки бюджетного місяця household
-- (25.10–24.11 при month_start_day = 25 → 2026-11-01), як і в ядрі (HouseholdMonth.key = '2026-11').

-- Мітка бюджетного місяця для локальної дати household.
create or replace function private.budget_month_of(p_local_date date, p_start_day smallint)
returns date
language sql
immutable
set search_path = ''
as $$
  select case
           when p_start_day > 1 and extract(day from p_local_date) >= p_start_day
             then (date_trunc('month', p_local_date) + interval '1 month')::date
           else date_trunc('month', p_local_date)::date
         end;
$$;

create table public.budget_limits (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  budget_id uuid not null,
  month date not null check (extract(day from month) = 1),
  amount_minor bigint not null check (amount_minor > 0),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (budget_id, month),
  foreign key (household_id, budget_id) references public.budgets (household_id, id) on delete cascade
);
create index budget_limits_household_idx on public.budget_limits (household_id);

-- Перенесення: наявний ліміт діє з бюджетного місяця, у якому бюджет створено.
insert into public.budget_limits (household_id, budget_id, month, amount_minor, created_by, created_at)
select b.household_id, b.id,
       private.budget_month_of((b.created_at at time zone h.time_zone)::date, h.month_start_day),
       b.amount_minor, b.created_by, b.created_at
  from public.budgets b
  join public.households h on h.id = b.household_id;

alter table public.budgets drop column amount_minor;

create or replace function private.tg_budget_limits_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and (new.household_id <> old.household_id or new.budget_id <> old.budget_id
                           or new.month <> old.month) then
    raise exception 'Budget limit month/budget cannot be changed' using errcode = '42501';
  end if;
  if exists (select 1 from public.budgets b where b.id = new.budget_id and b.deleted_at is not null) then
    raise exception 'Budget is archived' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger budget_limits_validate before insert or update on public.budget_limits
  for each row execute function private.tg_budget_limits_validate();
create trigger budget_limits_updated_at before update on public.budget_limits
  for each row execute function private.tg_set_updated_at();
create trigger budget_limits_audit after insert or update or delete on public.budget_limits
  for each row execute function private.tg_audit();

-- ---------- Доступ: бюджети й ліміти — усі учасники ------------------------------------
drop policy budgets_insert on public.budgets;
drop policy budgets_update on public.budgets;
create policy budgets_insert on public.budgets for insert to authenticated
  with check (private.is_household_member(household_id));
create policy budgets_update on public.budgets for update to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));

alter table public.budget_limits enable row level security;
revoke all on public.budget_limits from anon, authenticated;
-- delete: прибрати власний ліміт місяця → місяць знову успадковує попередній.
grant select, insert, delete on public.budget_limits to authenticated;
grant update (amount_minor) on public.budget_limits to authenticated;
grant all on public.budget_limits to service_role;

create policy budget_limits_select on public.budget_limits for select to authenticated
  using (private.is_household_member(household_id));
create policy budget_limits_insert on public.budget_limits for insert to authenticated
  with check (private.is_household_member(household_id));
create policy budget_limits_update on public.budget_limits for update to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));
create policy budget_limits_delete on public.budget_limits for delete to authenticated
  using (private.is_household_member(household_id));

-- ---------- Задати ліміт на місяць -------------------------------------------------------
-- Створює бюджет категорії (або загальний), якщо активного ще немає, і записує ліміт місяця
-- (повторний виклик для того ж місяця оновлює ліміт). security invoker — працює RLS.
create or replace function public.set_budget_limit(
  p_household_id uuid,
  p_category_id uuid,
  p_month date,
  p_amount_minor bigint,
  p_warn_pct smallint default null
)
returns table (budget_id uuid, month date, amount_minor bigint, warn_pct smallint)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  b public.budgets;
  m date := date_trunc('month', p_month)::date;
begin
  if p_month is null or p_month <> m then
    raise exception 'Month must be the first day of a month' using errcode = '22023';
  end if;
  if p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'Limit must be positive' using errcode = '22023';
  end if;
  select * into b from public.budgets x
   where x.household_id = p_household_id and x.category_id is not distinct from p_category_id
     and x.deleted_at is null;
  if not found then
    insert into public.budgets (household_id, category_id, warn_pct)
    values (p_household_id, p_category_id, coalesce(p_warn_pct, 80))
    returning * into b;
  elsif p_warn_pct is not null and p_warn_pct <> b.warn_pct then
    update public.budgets x set warn_pct = p_warn_pct where x.id = b.id returning * into b;
    if b.id is null then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
  end if;
  insert into public.budget_limits as l (household_id, budget_id, month, amount_minor)
  values (p_household_id, b.id, m, p_amount_minor)
  on conflict on constraint budget_limits_budget_id_month_key
  do update set amount_minor = excluded.amount_minor;
  return query select b.id, m, p_amount_minor, b.warn_pct;
end;
$$;

-- ---------- Стан бюджетів за період ----------------------------------------------------
-- Ліміт — запис budget_limits для місяця-мітки періоду (p_to - 1 день) або найближчий
-- попередній. Бюджет без ліміту на цей місяць (задано пізніше) у результат не входить.
drop function public.budget_status(uuid, date, date);
create function public.budget_status(p_household_id uuid, p_from date, p_to date)
returns table (
  budget_id uuid,
  category_id uuid,
  amount_minor bigint,
  limit_month date,
  warn_pct smallint,
  spent_minor bigint,
  remaining_minor bigint,
  used_pct numeric,
  status text
)
language sql
stable
security invoker
set search_path = ''
as $$
  with h as (
    select private.budget_month_of(p_to - 1, x.month_start_day) as month
      from public.households x where x.id = p_household_id
  ),
  lim as (
    select b.id, b.household_id, b.category_id, b.warn_pct, l.amount_minor, l.month
      from public.budgets b
      cross join h
      join lateral (
        select bl.amount_minor, bl.month from public.budget_limits bl
         where bl.budget_id = b.id and bl.month <= h.month
         order by bl.month desc limit 1
      ) l on true
     where b.household_id = p_household_id and b.deleted_at is null
  ),
  spent as (
    select b.id,
           coalesce((select sum(t.base_amount_minor)
                       from public.transactions t
                       left join public.categories c on c.id = t.category_id
                      where t.household_id = b.household_id and t.deleted_at is null and t.type = 'expense'
                        and t.local_date >= p_from and t.local_date < p_to
                        and (b.category_id is null or t.category_id = b.category_id or c.parent_id = b.category_id)),
                    0)::bigint as spent_minor
      from lim b
  )
  select b.id, b.category_id, b.amount_minor, b.month, b.warn_pct, s.spent_minor, b.amount_minor - s.spent_minor,
         round(s.spent_minor * 100.0 / b.amount_minor, 1),
         case when s.spent_minor > b.amount_minor then 'exceeded'
              when s.spent_minor * 100 >= b.amount_minor * b.warn_pct then 'warning'
              else 'ok' end
    from lim b
    join spent s on s.id = b.id
   order by b.category_id nulls first;
$$;

revoke execute on function private.budget_month_of(date, smallint) from public, anon;
grant execute on function private.budget_month_of(date, smallint) to authenticated, service_role;
revoke execute on function public.set_budget_limit(uuid, uuid, date, bigint, smallint) from public, anon;
grant execute on function public.set_budget_limit(uuid, uuid, date, bigint, smallint) to authenticated, service_role;
revoke execute on function public.budget_status(uuid, date, date) from public, anon;
grant execute on function public.budget_status(uuid, date, date) to authenticated, service_role;
