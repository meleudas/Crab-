-- =====================================================================================
-- Фаза 2 (1/2): життєвий цикл household і «поточний household» користувача.
--
-- Рішення:
--   * household більше не видаляється жорстко клієнтом: soft delete (deleted_at) з 30 днями
--     на відновлення; після цього — purge (private.purge_deleted_households, pg_cron щодня);
--   * коли виходить останній учасник, household soft-delete'иться, а його профіль лишається,
--     щоб він міг відновити household протягом 30 днів;
--   * дані soft-deleted household недоступні нікому: хелпери членства враховують лише активні.
-- =====================================================================================

-- ---------- Безпечні default privileges ------------------------------------------------
-- Supabase за замовчуванням видає anon/authenticated ALL на нові таблиці й EXECUTE на нові
-- функції в public. Вимикаємо це: кожна нова таблиця/функція отримує гранти лише явно.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from public;

-- ---------- Хелпери членства: лише активні household -----------------------------------
create or replace function private.is_household_member(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
      join public.households h on h.id = p.household_id
     where p.household_id = p_household_id and p.user_id = (select auth.uid()) and h.deleted_at is null
  );
$$;

create or replace function private.is_household_owner(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
      join public.households h on h.id = p.household_id
     where p.household_id = p_household_id and p.user_id = (select auth.uid()) and p.role = 'owner'
       and h.deleted_at is null
  );
$$;

-- Owner soft-deleted household (у межах вікна відновлення) — щоб бачити його і відновити.
create or replace function private.is_deleted_household_owner(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
      join public.households h on h.id = p.household_id
     where p.household_id = p_household_id and p.user_id = (select auth.uid()) and p.role = 'owner'
       and h.deleted_at is not null and h.deleted_at > now() - interval '30 days'
  );
$$;

revoke all on function private.is_deleted_household_owner(uuid) from public, anon;
grant execute on function private.is_deleted_household_owner(uuid) to authenticated;

drop policy households_select on public.households;
create policy households_select on public.households for select to authenticated
  using (private.is_household_member(id) or private.is_deleted_household_owner(id));

-- Жорстке видалення й зміна deleted_at — тільки через RPC.
drop policy households_delete on public.households;
revoke delete on public.households from authenticated;
revoke update (deleted_at) on public.households from authenticated;

-- ---------- Вихід останнього учасника → soft delete household -------------------------
drop trigger profiles_cleanup on public.profiles;
drop function private.tg_profiles_cleanup();

create or replace function private.tg_profiles_last_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.profiles p where p.household_id = old.household_id and p.id <> old.id) then
    return old;
  end if;
  if not exists (select 1 from public.households h where h.id = old.household_id) then
    return old; -- purge / каскад
  end if;
  update public.households set deleted_at = coalesce(deleted_at, now()) where id = old.household_id;
  -- Клієнт (роль authenticated) виходить сам: профіль лишаємо, щоб він міг відновити household.
  -- Каскад з auth.users (видалення акаунта) — дозволяємо: household лишається soft-deleted і
  -- буде очищений purge'ем.
  if current_setting('role', true) = 'authenticated' then
    return null;
  end if;
  return old;
end;
$$;

create trigger profiles_last_member before delete on public.profiles
  for each row execute function private.tg_profiles_last_member();

-- ---------- RPC: видалити / відновити household ---------------------------------------
create or replace function public.delete_household(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_household_owner(p_household_id) then
    raise exception 'Only an owner can delete the household' using errcode = '42501';
  end if;
  update public.households set deleted_at = now() where id = p_household_id;
  update public.user_preferences set current_household_id = null where current_household_id = p_household_id;
end;
$$;

create or replace function public.restore_household(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_deleted_household_owner(p_household_id) then
    raise exception 'Household cannot be restored (not an owner or restore window of 30 days has passed)'
      using errcode = '42501';
  end if;
  update public.households set deleted_at = null where id = p_household_id;
end;
$$;

-- Остаточне видалення soft-deleted household старших за 30 днів (каскадом з усіма даними).
create or replace function private.purge_deleted_households(p_older_than interval default interval '30 days')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  delete from public.households where deleted_at is not null and deleted_at < now() - p_older_than;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function private.purge_deleted_households(interval) from public, anon, authenticated;

-- Щоденний purge через pg_cron (якщо розширення доступне; інакше — зовнішній job, див. docs).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('purge-deleted-households', '17 3 * * *',
                          'select private.purge_deleted_households()');
  end if;
exception when others then
  raise notice 'pg_cron is not available, schedule private.purge_deleted_households() externally: %', sqlerrm;
end;
$$;

-- ---------- Поточний household користувача (перемикач у web, згодом у боті) -----------
create table public.user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  current_household_id uuid references public.households (id) on delete set null,
  locale text check (locale is null or locale in ('uk', 'en')),
  updated_at timestamptz not null default now()
);

create trigger user_preferences_updated_at before update on public.user_preferences
  for each row execute function private.tg_set_updated_at();

alter table public.user_preferences enable row level security;
revoke all on public.user_preferences from anon, authenticated;
grant select on public.user_preferences to authenticated;
grant update (locale) on public.user_preferences to authenticated;
create policy user_preferences_select on public.user_preferences for select to authenticated
  using (user_id = (select auth.uid()));
create policy user_preferences_update on public.user_preferences for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create or replace function public.set_current_household(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if p_household_id is not null and not private.is_household_member(p_household_id) then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
  insert into public.user_preferences (user_id, current_household_id)
  values (uid, p_household_id)
  on conflict (user_id) do update set current_household_id = excluded.current_household_id;
end;
$$;

-- Household'и користувача для перемикача: активні + soft-deleted, які ще можна відновити.
create or replace function public.my_households()
returns table (
  household_id uuid,
  name text,
  role public.household_role,
  base_currency char(3),
  time_zone text,
  locale text,
  month_start_day smallint,
  deleted_at timestamptz,
  is_current boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select h.id, h.name, p.role, h.base_currency, h.time_zone, h.locale, h.month_start_day, h.deleted_at,
         coalesce(up.current_household_id = h.id, false)
    from public.profiles p
    join public.households h on h.id = p.household_id
    left join public.user_preferences up on up.user_id = p.user_id
   where p.user_id = (select auth.uid())
     and (h.deleted_at is null or (p.role = 'owner' and h.deleted_at > now() - interval '30 days'))
   order by h.deleted_at nulls first, h.name;
$$;

-- create_household / accept_household_invite одразу роблять household поточним.
create or replace function private.tg_profiles_set_current()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_preferences (user_id, current_household_id)
  values (new.user_id, new.household_id)
  on conflict (user_id) do update set current_household_id = excluded.current_household_id;
  return new;
end;
$$;

create trigger profiles_set_current after insert on public.profiles
  for each row execute function private.tg_profiles_set_current();

revoke execute on function public.delete_household(uuid) from public, anon;
revoke execute on function public.restore_household(uuid) from public, anon;
revoke execute on function public.set_current_household(uuid) from public, anon;
revoke execute on function public.my_households() from public, anon;
grant execute on function public.delete_household(uuid) to authenticated;
grant execute on function public.restore_household(uuid) to authenticated;
grant execute on function public.set_current_household(uuid) to authenticated;
grant execute on function public.my_households() to authenticated;
