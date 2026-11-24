-- Фаза 9: AI-порадник (Telegram + веб) і місячний дайджест.
-- Порадник читає дані лише через наявні RPC аналітики під RLS користувача (модель не пише SQL);
-- зміни (бюджет, ціль) — тільки через дію в advisor_actions, яку користувач підтверджує сам.

-- ---------- Журнал AI: нові призначення -------------------------------------------------------
alter table public.llm_calls drop constraint llm_calls_purpose_check;
alter table public.llm_calls add constraint llm_calls_purpose_check
  check (purpose in ('parse_entry', 'transcribe', 'parse_receipt', 'advisor', 'digest_comment'));

-- ---------- Історія розмови з порадником (кожен бачить лише свою) -------------------------------
create table public.advisor_messages (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 8000),
  -- період і фільтри відповіді («Період: листопад 2026 …»), кілька — через перенос рядка
  scope text check (char_length(scope) <= 2000),
  channel text not null check (channel in ('web', 'telegram')),
  created_at timestamptz not null default now(),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade
);
create index advisor_messages_user_idx on public.advisor_messages (household_id, user_id, created_at desc);

alter table public.advisor_messages enable row level security;
revoke all on public.advisor_messages from anon, authenticated;
grant select, delete on public.advisor_messages to authenticated;
grant insert (household_id, role, content, scope, channel) on public.advisor_messages to authenticated;
grant all on public.advisor_messages to service_role;

create policy advisor_messages_select on public.advisor_messages for select to authenticated
  using (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy advisor_messages_insert on public.advisor_messages for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy advisor_messages_delete on public.advisor_messages for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------- Дії порадника: чекають підтвердження користувача ------------------------------------
create table public.advisor_actions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('budget', 'goal')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and payload ->> 'kind' = kind),
  summary text not null check (char_length(summary) between 1 and 500),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'cancelled')),
  -- id створеного бюджету чи цілі
  result_id uuid,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade
);
create index advisor_actions_user_idx on public.advisor_actions (household_id, user_id, created_at desc);

alter table public.advisor_actions enable row level security;
revoke all on public.advisor_actions from anon, authenticated;
grant select on public.advisor_actions to authenticated;
grant insert (household_id, kind, payload, summary) on public.advisor_actions to authenticated;
grant update (status, result_id, resolved_at) on public.advisor_actions to authenticated;
grant all on public.advisor_actions to service_role;

create policy advisor_actions_select on public.advisor_actions for select to authenticated
  using (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy advisor_actions_insert on public.advisor_actions for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy advisor_actions_update on public.advisor_actions for update to authenticated
  using (user_id = (select auth.uid()) and private.is_household_member(household_id))
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));

-- Дію вирішують один раз: змінити підтверджену чи скасовану (крім запису result_id після
-- виконання або повернення в pending, якщо виконання впало) не можна.
create or replace function private.tg_advisor_actions_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kind is distinct from old.kind or new.payload is distinct from old.payload
     or new.summary is distinct from old.summary then
    raise exception 'Advisor action content is immutable' using errcode = '42501';
  end if;
  if not (
       (old.status = 'pending' and new.status in ('confirmed', 'cancelled'))
    or (old.status = 'confirmed' and new.status = 'confirmed' and old.result_id is null)
    or (old.status = 'confirmed' and new.status = 'pending' and old.result_id is null)
  ) then
    raise exception 'Advisor action is already resolved' using errcode = '23514';
  end if;
  new.resolved_at := case when new.status = 'pending' then null else coalesce(old.resolved_at, now()) end;
  return new;
end;
$$;
create trigger advisor_actions_transition before update on public.advisor_actions
  for each row execute function private.tg_advisor_actions_transition();

-- ---------- Місячний дайджест ------------------------------------------------------------------
alter table private.jobs drop constraint jobs_kind_check;
alter table private.jobs add constraint jobs_kind_check
  check (kind in ('budget_check', 'recurring_due', 'price_check', 'weekly_digest', 'monthly_digest'));

-- Перший день бюджетного місяця, з 09:00 за часом household → підсумок щойно завершеного місяця.
-- Раз на місяць: ключ перевіряється серед усіх задач, не лише незабраних.
create or replace function private.enqueue_monthly_digests(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  insert into private.jobs (kind, household_id, payload, dedupe_key)
  select 'monthly_digest', h.id, jsonb_build_object('month_key', m.mk, 'local_date', m.ld),
         'monthly_digest:' || h.id || ':' || m.mk
    from public.households h
    cross join lateral (select (p_now at time zone h.time_zone) as lt) l
    cross join lateral (select l.lt::date as ld, to_char(l.lt::date - 1, 'YYYY-MM') as mk) m
   where h.deleted_at is null
     and extract(day from l.lt) = h.month_start_day and extract(hour from l.lt) >= 9
     and exists (select 1 from public.profiles p
                   join public.telegram_links t on t.user_id = p.user_id and t.status = 'active'
                  where p.household_id = h.id and p.notify_digest_telegram)
     and not exists (select 1 from private.jobs j where j.dedupe_key = 'monthly_digest:' || h.id || ':' || m.mk)
  on conflict (dedupe_key) where status = 'pending' do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Тип результату змінюється → drop + create (Edge Function бота читає лише перші дві колонки).
drop function public.bot_run_schedules(timestamptz);
create function public.bot_run_schedules(p_now timestamptz default now())
returns table (occurrences integer, digests integer, monthly_digests integer)
language sql
security definer
set search_path = ''
as $$
  select private.schedule_recurring(p_now), private.enqueue_weekly_digests(p_now),
         private.enqueue_monthly_digests(p_now);
$$;

revoke all on function private.tg_advisor_actions_transition() from public, anon, authenticated;
revoke all on function private.enqueue_monthly_digests(timestamptz) from public, anon, authenticated;
revoke all on function public.bot_run_schedules(timestamptz) from public, anon, authenticated;
grant execute on function public.bot_run_schedules(timestamptz) to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('monthly-digests', '11 * * * *', $job$select private.enqueue_monthly_digests()$job$);
  else
    raise notice 'pg_cron is not available, schedule private.enqueue_monthly_digests() hourly';
  end if;
exception when others then
  raise notice 'Phase 9 schedule was not created: %', sqlerrm;
end;
$$;
