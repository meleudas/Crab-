-- Фаза 3: місячні бюджети (ліміти) на категорію і загальний бюджет household.
--
-- * budgets.category_id = null → загальний бюджет на всі витрати місяця.
-- * Бюджет на кореневу категорію враховує і її підкатегорії.
-- * Ліміт — у базовій валюті household, витрачене рахується з base_amount_minor.
-- * Ліміт діє для кожного бюджетного місяця, доки його не змінять (історії лімітів поки немає).
-- * Поріг попередження warn_pct (за замовчуванням 80%); 100% — перевищення.
-- * Ролловер невикористаного залишку відкладено (див. SPEC M6, «опційно»).
-- * Задавати бюджети може лише owner; бачать усі учасники.

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  category_id uuid,
  amount_minor bigint not null check (amount_minor > 0),
  warn_pct smallint not null default 80 check (warn_pct between 1 and 100),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (household_id, id),
  foreign key (household_id, category_id) references public.categories (household_id, id)
);

-- Один активний бюджет на категорію (і один загальний) у household.
create unique index budgets_active_uidx on public.budgets (household_id, category_id) nulls not distinct
  where deleted_at is null;

create or replace function private.tg_budgets_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  k public.category_kind;
  cat_deleted timestamptz;
begin
  if new.category_id is not null then
    select c.kind, c.deleted_at into k, cat_deleted from public.categories c
     where c.id = new.category_id and c.household_id = new.household_id;
    -- невидима через RLS категорія → відхилить FK / RLS
    if k is null then
      return new;
    end if;
    if k <> 'expense' then
      raise exception 'Budgets apply to expense categories only' using errcode = '23514';
    end if;
    if cat_deleted is not null and new.deleted_at is null then
      raise exception 'Category is archived' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE' and (new.household_id <> old.household_id
                           or new.category_id is distinct from old.category_id) then
    raise exception 'Budget household/category cannot be changed' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger budgets_validate before insert or update on public.budgets
  for each row execute function private.tg_budgets_validate();
create trigger budgets_updated_at before update on public.budgets
  for each row execute function private.tg_set_updated_at();
create trigger budgets_audit after insert or update or delete on public.budgets
  for each row execute function private.tg_audit();

alter table public.budgets enable row level security;
revoke all on public.budgets from anon, authenticated;
grant select, insert on public.budgets to authenticated;
grant update (amount_minor, warn_pct, deleted_at) on public.budgets to authenticated;
grant all on public.budgets to service_role;

create policy budgets_select on public.budgets for select to authenticated
  using (private.is_household_member(household_id));
create policy budgets_insert on public.budgets for insert to authenticated
  with check (private.is_household_owner(household_id));
create policy budgets_update on public.budgets for update to authenticated
  using (private.is_household_owner(household_id))
  with check (private.is_household_owner(household_id));

-- ---------- Стан бюджетів за період ----------------------------------------------------
-- security invoker: витрачене рахується по транзакціях, які бачить користувач
-- (як period_summary), тож цифри збігаються з дашбордом цього користувача.
create or replace function public.budget_status(p_household_id uuid, p_from date, p_to date)
returns table (
  budget_id uuid,
  category_id uuid,
  amount_minor bigint,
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
  with spent as (
    select b.id,
           coalesce((select sum(t.base_amount_minor)
                       from public.transactions t
                       left join public.categories c on c.id = t.category_id
                      where t.household_id = b.household_id and t.deleted_at is null and t.type = 'expense'
                        and t.local_date >= p_from and t.local_date < p_to
                        and (b.category_id is null or t.category_id = b.category_id or c.parent_id = b.category_id)),
                    0)::bigint as spent_minor
      from public.budgets b
     where b.household_id = p_household_id and b.deleted_at is null
  )
  select b.id, b.category_id, b.amount_minor, b.warn_pct, s.spent_minor, b.amount_minor - s.spent_minor,
         round(s.spent_minor * 100.0 / b.amount_minor, 1),
         case when s.spent_minor > b.amount_minor then 'exceeded'
              when s.spent_minor * 100 >= b.amount_minor * b.warn_pct then 'warning'
              else 'ok' end
    from public.budgets b
    join spent s on s.id = b.id
   order by b.category_id nulls first;
$$;

revoke execute on function public.budget_status(uuid, date, date) from public, anon;
grant execute on function public.budget_status(uuid, date, date) to authenticated, service_role;
