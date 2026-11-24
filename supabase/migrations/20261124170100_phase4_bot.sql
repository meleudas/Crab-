-- Фаза 4: Telegram-бот (ручний формат вводу, без AI).
--
-- Модель доступу бота: бот-сервер тримає service_role ключ лише для трьох речей —
-- прив'язати Telegram за одноразовим токеном, знайти користувача за telegram_user_id і
-- дедуплікувати апдейти. Усі фінансові дії бот виконує ВІД ІМЕНІ користувача: мінтить
-- короткий JWT (role = authenticated, sub = user_id, crab_channel = telegram), тож працюють
-- ті самі RLS і security invoker RPC, що й у web. Підробити claim crab_channel може лише той,
-- хто знає JWT-секрет проєкту.

-- ---------- Аудит: канал з JWT-claim ---------------------------------------------------
create or replace function private.request_channel()
returns text
language sql
stable
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('app.channel', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'crab_channel'
  );
$$;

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
    if tg_op = 'DELETE' then return old; end if;
  else
    hid := coalesce(rec, old_rec) ->> 'household_id';
    if tg_op = 'DELETE' and not exists (select 1 from public.households h where h.id = hid) then
      return old;
    end if;
  end if;

  ch := private.request_channel();
  if ch is null or ch not in ('web', 'telegram', 'assistant', 'system') then
    ch := case when auth.uid() is null then 'system' else 'web' end;
  end if;

  insert into public.audit_log (household_id, actor_user_id, channel, action, entity_type, entity_id, before, after)
  values (hid, auth.uid(), ch::public.audit_channel, act, tg_table_name,
          (coalesce(rec, old_rec) ->> 'id')::uuid, old_rec, rec);

  return coalesce(new, old);
end;
$$;

-- ---------- Рахунок бота за замовчуванням (на кожне членство) ---------------------------
alter table public.profiles add column default_account_id uuid;
alter table public.profiles
  add constraint profiles_default_account_fk foreign key (household_id, default_account_id)
  references public.accounts (household_id, id) on delete set null (default_account_id);
grant update (default_account_id) on public.profiles to authenticated;

-- Мої налаштування в household (роль, ім'я, рахунок бота).
create or replace function public.my_member_settings(p_household_id uuid)
returns table (role public.household_role, display_name text, default_account_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.role, p.display_name, p.default_account_id
    from public.profiles p
   where p.household_id = p_household_id and p.user_id = (select auth.uid());
$$;

create or replace function public.set_default_account(p_household_id uuid, p_account_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_account_id is not null and not exists (
    select 1 from public.accounts a
     where a.id = p_account_id and a.household_id = p_household_id and a.deleted_at is null) then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  update public.profiles p set default_account_id = p_account_id
   where p.household_id = p_household_id and p.user_id = (select auth.uid());
  if not found then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
end;
$$;

-- ---------- Чернетки бота (попередній перегляд перед збереженням) -------------------------
-- Бот працює через webhook без пам'яті між запитами, тож стан діалогу — у БД.
create table public.bot_drafts (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  chat_id bigint not null,
  message_id bigint,
  kind text not null check (kind in ('transaction', 'transfer')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'saved', 'cancelled')),
  -- що бот чекає текстом: сума, дата, курс, вибір із неоднозначної суми…
  awaiting text,
  result_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 day',
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade
);
create index bot_drafts_user_chat_idx on public.bot_drafts (user_id, chat_id, id desc);
create trigger bot_drafts_updated_at before update on public.bot_drafts
  for each row execute function private.tg_set_updated_at();

alter table public.bot_drafts enable row level security;
revoke all on public.bot_drafts from anon, authenticated;
grant select, insert on public.bot_drafts to authenticated;
grant update (message_id, payload, status, awaiting, result_id) on public.bot_drafts to authenticated;
grant all on public.bot_drafts to service_role;

create policy bot_drafts_select on public.bot_drafts for select to authenticated
  using (user_id = (select auth.uid()));
create policy bot_drafts_insert on public.bot_drafts for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy bot_drafts_update on public.bot_drafts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------- Дедуплікація апдейтів Telegram (повторна доставка вебхука) --------------------
create table private.telegram_updates (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);

-- true — апдейт новий і його треба обробити; false — уже оброблявся.
create or replace function public.bot_claim_update(p_update_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.telegram_updates (update_id) values (p_update_id) on conflict do nothing;
  return found;
end;
$$;

-- Обробка впала — звільнити апдейт, щоб повтор Telegram його обробив.
create or replace function public.bot_release_update(p_update_id bigint)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.telegram_updates where update_id = p_update_id;
$$;

-- Користувач за активною прив'язкою Telegram (null — не прив'язаний).
create or replace function public.bot_resolve_telegram_user(p_telegram_user_id bigint)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select l.user_id from public.telegram_links l
   where l.telegram_user_id = p_telegram_user_id and l.status = 'active';
$$;

create or replace function private.purge_telegram_updates(p_older_than interval default '7 days')
returns bigint
language sql
security definer
set search_path = ''
as $$
  with d as (delete from private.telegram_updates where received_at < now() - p_older_than returning 1)
  select count(*) from d;
$$;

-- ---------- /undo: остання моя дія з транзакцією АБО переказом ---------------------------
create or replace function public.undo_last_entry(p_household_id uuid)
returns table (entity_type text, entity_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.audit_log;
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
    perform private.undo_audit_entry(a.id);
  else
    perform public.undo_transfer(a.entity_id);
  end if;
  return query select a.entity_type, a.entity_id;
end;
$$;

-- ---------- Гранти й розклад ---------------------------------------------------------------
revoke all on function private.request_channel() from public, anon;
grant execute on function private.request_channel() to authenticated, service_role;
revoke all on function private.purge_telegram_updates(interval) from public, anon, authenticated;
revoke all on function public.bot_claim_update(bigint) from public, anon, authenticated;
revoke all on function public.bot_release_update(bigint) from public, anon, authenticated;
revoke all on function public.bot_resolve_telegram_user(bigint) from public, anon, authenticated;
grant execute on function public.bot_claim_update(bigint) to service_role;
grant execute on function public.bot_release_update(bigint) to service_role;
grant execute on function public.bot_resolve_telegram_user(bigint) to service_role;
revoke all on function public.my_member_settings(uuid) from public, anon;
revoke all on function public.set_default_account(uuid, uuid) from public, anon;
revoke all on function public.undo_last_entry(uuid) from public, anon;
grant execute on function public.my_member_settings(uuid) to authenticated, service_role;
grant execute on function public.set_default_account(uuid, uuid) to authenticated, service_role;
grant execute on function public.undo_last_entry(uuid) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('purge-telegram-updates', '41 3 * * *',
                          $job$select private.purge_telegram_updates()$job$);
  end if;
end;
$$;
