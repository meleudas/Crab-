-- =====================================================================================
-- Фаза 1: Row Level Security, гранти й хелпери членства.
--
-- Модель доступу (SPEC §3):
--   * anon — не має доступу ні до чого, крім довідника валют;
--   * authenticated — бачить лише household'и, де має профіль (private.is_household_member);
--   * owner — налаштування household, учасники, запрошення, аудит, жорстке видалення;
--   * member — рахунки/категорії/перекази household, свої й спільні транзакції;
--     не керує учасниками й налаштуваннями;
--   * service_role (сервер/бот) — обходить RLS; ключ ніколи не потрапляє в клієнт.
-- Захист у два шари: гранти на рівні таблиць/колонок (що взагалі можна змінювати) +
-- RLS-політики (які рядки).
-- =====================================================================================

-- ---------- Хелпери членства (security definer, щоб не рекурсувати через RLS profiles) --
create or replace function private.is_household_member(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
     where p.household_id = p_household_id and p.user_id = (select auth.uid())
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
     where p.household_id = p_household_id and p.user_id = (select auth.uid()) and p.role = 'owner'
  );
$$;

grant usage on schema private to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_household_member(uuid) to authenticated;
grant execute on function private.is_household_owner(uuid) to authenticated;

-- Тригерні функції, що пишуть/читають поза RLS викликача.
alter function private.tg_households_validate() security definer;

-- ---------- Захист останнього owner'а і прибирання порожнього household ---------------
create or replace function private.tg_profiles_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.households h where h.id = old.household_id) then
    return coalesce(new, old); -- каскадне видалення household
  end if;
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role <> 'owner') then
    if not exists (select 1 from public.profiles p
                    where p.household_id = old.household_id and p.role = 'owner' and p.id <> old.id)
       and exists (select 1 from public.profiles p
                    where p.household_id = old.household_id and p.id <> old.id) then
      raise exception 'Household must keep at least one owner' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE' and (new.household_id <> old.household_id or new.user_id <> old.user_id) then
    raise exception 'Membership cannot be moved' using errcode = '23514';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger profiles_guard before update or delete on public.profiles
  for each row execute function private.tg_profiles_guard();

-- Останній учасник вийшов → household (і всі його дані) видаляється.
create or replace function private.tg_profiles_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.household_id = old.household_id) then
    delete from public.households h where h.id = old.household_id;
  end if;
  return old;
end;
$$;

create trigger profiles_cleanup after delete on public.profiles
  for each row execute function private.tg_profiles_cleanup();

-- ---------- Гранти: спочатку все забираємо, далі даємо мінімум --------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

grant select on public.currencies to anon, authenticated;

grant select, delete on public.households to authenticated;
grant update (name, base_currency, time_zone, locale, month_start_day, deleted_at)
  on public.households to authenticated;

grant select, delete on public.profiles to authenticated;
grant update (display_name, role) on public.profiles to authenticated;

grant select on public.household_invites to authenticated;

grant select, delete on public.telegram_links to authenticated;
grant update (status, revoked_at) on public.telegram_links to authenticated;
-- telegram_link_tokens: жодних грантів, лише через RPC.

grant select, insert, delete on public.accounts to authenticated;
grant update (name, type, opening_balance_minor, is_active, sort_order, deleted_at)
  on public.accounts to authenticated;

grant select, insert, delete on public.categories to authenticated;
grant update (name, icon, parent_id, sort_order, deleted_at) on public.categories to authenticated;

grant select, insert, delete on public.fx_rates to authenticated;

grant select, insert, delete on public.transactions to authenticated;
grant update (account_id, type, amount_minor, currency, base_amount_minor, fx_rate, fx_rate_source,
              fx_rate_date, occurred_at, local_date, category_id, merchant, note, is_shared, deleted_at)
  on public.transactions to authenticated;

grant select, insert, delete on public.transfers to authenticated;
grant update (from_account_id, to_account_id, from_amount_minor, to_amount_minor, fx_rate,
              fx_rate_source, occurred_at, local_date, note, deleted_at)
  on public.transfers to authenticated;

grant select on public.audit_log to authenticated;

-- ---------- RLS на кожній таблиці -----------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['currencies', 'households', 'profiles', 'household_invites',
                           'telegram_links', 'telegram_link_tokens', 'accounts', 'categories',
                           'fx_rates', 'transactions', 'transfers', 'audit_log'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end;
$$;

-- currencies
create policy currencies_select on public.currencies for select to anon, authenticated using (true);

-- households
create policy households_select on public.households for select to authenticated
  using (private.is_household_member(id));
create policy households_update on public.households for update to authenticated
  using (private.is_household_owner(id)) with check (private.is_household_owner(id));
create policy households_delete on public.households for delete to authenticated
  using (private.is_household_owner(id));

-- profiles
create policy profiles_select on public.profiles for select to authenticated
  using (private.is_household_member(household_id));
-- Своє ім'я може змінити кожен; роль — лише owner (додатково перевіряє тригер нижче).
create policy profiles_update on public.profiles for update to authenticated
  using (user_id = (select auth.uid()) or private.is_household_owner(household_id))
  with check (user_id = (select auth.uid()) or private.is_household_owner(household_id));
-- Owner видаляє учасників; будь-хто може вийти сам.
create policy profiles_delete on public.profiles for delete to authenticated
  using (user_id = (select auth.uid()) or private.is_household_owner(household_id));

create or replace function private.tg_profiles_role_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role <> old.role and (select auth.uid()) is not null
     and not private.is_household_owner(old.household_id) then
    raise exception 'Only an owner can change roles' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger profiles_role_guard before update of role on public.profiles
  for each row execute function private.tg_profiles_role_guard();

-- household_invites (створення/прийняття — через RPC)
create policy household_invites_select on public.household_invites for select to authenticated
  using (private.is_household_owner(household_id));

-- telegram_links: користувач бачить і відв'язує лише свої
create policy telegram_links_select on public.telegram_links for select to authenticated
  using (user_id = (select auth.uid()));
create policy telegram_links_update on public.telegram_links for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy telegram_links_delete on public.telegram_links for delete to authenticated
  using (user_id = (select auth.uid()));

-- accounts
create policy accounts_select on public.accounts for select to authenticated
  using (private.is_household_member(household_id));
create policy accounts_insert on public.accounts for insert to authenticated
  with check (private.is_household_member(household_id));
create policy accounts_update on public.accounts for update to authenticated
  using (private.is_household_member(household_id))
  with check (private.is_household_member(household_id));
create policy accounts_delete on public.accounts for delete to authenticated
  using (private.is_household_owner(household_id));

-- categories: системні редагує лише owner, кастомні — будь-хто з household
create policy categories_select on public.categories for select to authenticated
  using (private.is_household_member(household_id));
create policy categories_insert on public.categories for insert to authenticated
  with check (private.is_household_member(household_id) and not is_system);
create policy categories_update on public.categories for update to authenticated
  using (private.is_household_owner(household_id)
         or (not is_system and private.is_household_member(household_id)))
  with check (private.is_household_member(household_id));
create policy categories_delete on public.categories for delete to authenticated
  using (private.is_household_owner(household_id));

-- fx_rates: глобальні (НБУ) читають усі автентифіковані, пише лише сервер;
-- ручні курси household — його учасники. Курси незмінні: виправлення = новий рядок.
create policy fx_rates_select on public.fx_rates for select to authenticated
  using (household_id is null or private.is_household_member(household_id));
create policy fx_rates_insert on public.fx_rates for insert to authenticated
  with check (household_id is not null and source = 'manual'
              and private.is_household_member(household_id));
create policy fx_rates_delete on public.fx_rates for delete to authenticated
  using (household_id is not null and private.is_household_member(household_id));

-- transactions: owner бачить усе; member — свої та спільні (is_shared)
create policy transactions_select on public.transactions for select to authenticated
  using (private.is_household_member(household_id)
         and (is_shared or user_id = (select auth.uid()) or private.is_household_owner(household_id)));
create policy transactions_insert on public.transactions for insert to authenticated
  with check (private.is_household_member(household_id) and user_id = (select auth.uid()));
create policy transactions_update on public.transactions for update to authenticated
  using (private.is_household_member(household_id)
         and (is_shared or user_id = (select auth.uid()) or private.is_household_owner(household_id)))
  with check (private.is_household_member(household_id)
              and (is_shared or user_id = (select auth.uid()) or private.is_household_owner(household_id)));
create policy transactions_delete on public.transactions for delete to authenticated
  using (private.is_household_owner(household_id));

-- transfers: видимі всім учасникам household (рахунки спільні)
create policy transfers_select on public.transfers for select to authenticated
  using (private.is_household_member(household_id));
create policy transfers_insert on public.transfers for insert to authenticated
  with check (private.is_household_member(household_id) and user_id = (select auth.uid()));
create policy transfers_update on public.transfers for update to authenticated
  using (private.is_household_member(household_id)
         and (user_id = (select auth.uid()) or private.is_household_owner(household_id)))
  with check (private.is_household_member(household_id));
create policy transfers_delete on public.transfers for delete to authenticated
  using (private.is_household_owner(household_id));

-- audit_log: читає лише owner; пишуть тільки тригери (security definer)
create policy audit_log_select on public.audit_log for select to authenticated
  using (private.is_household_owner(household_id));

-- ---------- Баланси рахунків ----------------------------------------------------------
create or replace function public.account_balances(p_household_id uuid)
returns table (account_id uuid, currency char(3), balance_minor bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_household_member(p_household_id) then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
  return query
  select a.id,
         a.currency,
         (a.opening_balance_minor
          + coalesce((select sum(case t.type when 'income' then t.amount_minor else -t.amount_minor end)
                        from public.transactions t
                       where t.household_id = a.household_id and t.account_id = a.id
                         and t.deleted_at is null), 0)
          - coalesce((select sum(tr.from_amount_minor) from public.transfers tr
                       where tr.household_id = a.household_id and tr.from_account_id = a.id
                         and tr.deleted_at is null), 0)
          + coalesce((select sum(tr.to_amount_minor) from public.transfers tr
                       where tr.household_id = a.household_id and tr.to_account_id = a.id
                         and tr.deleted_at is null), 0))::bigint
    from public.accounts a
   where a.household_id = p_household_id and a.deleted_at is null
   order by a.sort_order, a.name;
end;
$$;

revoke execute on function public.account_balances(uuid) from public, anon;
grant execute on function public.account_balances(uuid) to authenticated, service_role;
