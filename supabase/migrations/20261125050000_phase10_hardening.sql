-- Фаза 10: hardening (рішення 64–71, SPEC §13).
-- * Ліміти частоти на household (бот + порадник): private.rate_limit_counters + public.consume_rate_limit.
-- * Алерти витрат на AI власнику household у Telegram: пороги 50 / 80 / 100 % денного ліміту,
--   тригер на llm_calls ставить задачу ai_cost_alert (кожен поріг — раз на день household).
-- * Бекапи: приватний бакет Storage `backups` (лише service_role), журнал private.backup_runs.
-- * Моніторинг: public.ops_health() для глибокої перевірки здоровʼя (черга, бекап, cron).
-- * Прибирання службових таблиць щодня (pg_cron).

-- ---------- Ліміти частоти ----------------------------------------------------------------------
create table private.rate_limit_counters (
  household_id uuid not null references public.households (id) on delete cascade,
  bucket text not null check (bucket in ('bot', 'ai')),
  window_start timestamptz not null,
  hits integer not null default 0 check (hits >= 0),
  primary key (household_id, bucket, window_start)
);

-- Ті самі числа, що RATE_LIMITS у @crab/core (тест звіряє): bot — 60 повідомлень за 5 хв,
-- ai — 60 запитів до моделі за годину. Фіксоване вікно.
create or replace function private.rate_limit_rule(p_bucket text, out max_hits integer, out window_sec integer)
language sql
immutable
set search_path = ''
as $$
  select case p_bucket when 'bot' then 60 when 'ai' then 60 end,
         case p_bucket when 'bot' then 300 when 'ai' then 3600 end;
$$;

-- Врахувати подію і сказати, чи вона в межах ліміту. Атомарно (upsert), спільно для всіх учасників
-- і каналів household. Викликає учасник (JWT користувача з бота/порадника) або service_role.
create or replace function public.consume_rate_limit(p_household_id uuid, p_bucket text)
returns table (allowed boolean, hits integer, max_hits integer, retry_after_sec integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  ws timestamptz;
  n integer;
begin
  if not private.is_household_member(p_household_id) and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Household not found' using errcode = 'P0002';
  end if;
  select * into r from private.rate_limit_rule(p_bucket);
  if r.max_hits is null then
    raise exception 'Unknown rate limit bucket %', p_bucket using errcode = '22023';
  end if;
  ws := to_timestamp(floor(extract(epoch from clock_timestamp()) / r.window_sec) * r.window_sec);
  insert into private.rate_limit_counters as c (household_id, bucket, window_start, hits)
  values (p_household_id, p_bucket, ws, 1)
  on conflict (household_id, bucket, window_start) do update set hits = c.hits + 1
  returning c.hits into n;
  return query select n <= r.max_hits, n, r.max_hits,
    greatest(1, ceil(extract(epoch from (ws + make_interval(secs => r.window_sec) - clock_timestamp())))::integer);
end;
$$;

-- ---------- Алерти витрат на AI (власнику) ---------------------------------------------------------
create table private.ai_cost_alerts (
  household_id uuid not null references public.households (id) on delete cascade,
  local_date date not null,
  threshold integer not null check (threshold in (50, 80, 100)),
  spent_usd numeric(12, 6) not null,
  limit_usd numeric(8, 2) not null,
  created_at timestamptz not null default now(),
  primary key (household_id, local_date, threshold)
);

alter table private.jobs drop constraint jobs_kind_check;
alter table private.jobs add constraint jobs_kind_check
  check (kind in ('budget_check', 'recurring_due', 'price_check', 'weekly_digest', 'monthly_digest',
                  'ai_cost_alert'));

-- Новий виклик AI → якщо витрати дня household перетнули поріг ліміту — задача ai_cost_alert.
-- Кілька порогів одразу (наприклад, дорогий чек) → одне повідомлення про найвищий; нижчі
-- позначаються, щоб не прийшли пізніше.
create or replace function private.tg_llm_calls_cost_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  tz text;
  lim numeric;
  d date;
  spent numeric;
  t integer;
  sent boolean := false;
begin
  if new.cost_usd is null or new.cost_usd <= 0 then
    return null;
  end if;
  select h.time_zone, h.ai_daily_limit_usd into tz, lim
    from public.households h where h.id = new.household_id and h.deleted_at is null;
  if lim is null or lim <= 0 then
    return null; -- AI вимкнено або household видалено
  end if;
  d := (new.created_at at time zone tz)::date;
  select coalesce(sum(c.cost_usd), 0) into spent
    from public.llm_calls c
   where c.household_id = new.household_id
     and c.created_at >= (d::timestamp at time zone tz)
     and c.created_at < ((d + 1)::timestamp at time zone tz);
  foreach t in array array[100, 80, 50] loop
    if spent >= lim * t / 100.0 then
      insert into private.ai_cost_alerts (household_id, local_date, threshold, spent_usd, limit_usd)
      values (new.household_id, d, t, spent, lim)
      on conflict do nothing;
      if found and not sent then
        insert into private.jobs (kind, household_id, payload, dedupe_key)
        values ('ai_cost_alert', new.household_id,
                jsonb_build_object('local_date', d, 'threshold', t, 'spent_usd', round(spent, 4),
                                   'limit_usd', lim),
                'ai_cost_alert:' || new.household_id || ':' || d || ':' || t)
        on conflict (dedupe_key) where status = 'pending' do nothing;
        sent := true;
      end if;
      sent := true; -- нижчі пороги — лише позначити
    end if;
  end loop;
  return null;
end;
$$;

create trigger llm_calls_cost_alert after insert on public.llm_calls
  for each row execute function private.tg_llm_calls_cost_alert();

-- Власник household з активним Telegram (service_role).
create or replace function public.bot_owner_recipients(p_household_id uuid)
returns table (user_id uuid, telegram_user_id bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p.user_id, l.telegram_user_id
    from public.profiles p
    join public.telegram_links l on l.user_id = p.user_id and l.status = 'active'
    join public.households h on h.id = p.household_id and h.deleted_at is null
   where p.household_id = p_household_id and p.role = 'owner';
$$;

-- ---------- Бекапи --------------------------------------------------------------------------------
-- Приватний бакет: жодних політик для authenticated/anon — читати й писати може лише service_role
-- (нічний pg_dump з GitHub Actions, docs/OPERATIONS.md).
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage schema is missing: bucket backups not created';
    return;
  end if;
  insert into storage.buckets (id, name, public)
  values ('backups', 'backups', false)
  on conflict (id) do update set public = false;
end;
$$;

create table private.backup_runs (
  id bigint generated always as identity primary key,
  object_path text check (char_length(object_path) <= 300),
  bytes bigint check (bytes >= 0),
  status text not null check (status in ('ok', 'error')),
  error text check (char_length(error) <= 500),
  created_at timestamptz not null default now()
);

create or replace function public.ops_record_backup(
  p_object_path text,
  p_bytes bigint,
  p_status text default 'ok',
  p_error text default null
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.backup_runs (object_path, bytes, status, error)
  values (left(p_object_path, 300), p_bytes, p_status, left(p_error, 500));
$$;

-- ---------- Здоровʼя (service_role) ---------------------------------------------------------------
-- Стан черги, останній бекап і cron-задачі для `GET …/healthz?deep=1`. Рішення «ок / ні» —
-- у коді (apps/bot/src/health.ts), тут лише факти.
create or replace function public.ops_health()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  jobs jsonb;
  backup jsonb;
  cron_jobs jsonb := null;
begin
  select jsonb_build_object(
           'pending', count(*) filter (where j.status = 'pending'),
           'overdue', count(*) filter (where j.status = 'pending' and j.available_at < now() - interval '15 minutes'),
           'stale_running', count(*) filter (where j.status = 'running' and j.locked_at < now() - interval '10 minutes'),
           'failed_24h', count(*) filter (where j.status = 'failed' and j.finished_at > now() - interval '24 hours'),
           'oldest_overdue_sec', coalesce(extract(epoch from now() - min(j.available_at) filter (
               where j.status = 'pending' and j.available_at < now() - interval '15 minutes'))::integer, 0))
    into jobs
    from private.jobs j;
  select coalesce(
           (select jsonb_build_object(
                     'at', b.created_at,
                     'age_hours', round((extract(epoch from now() - b.created_at) / 3600)::numeric, 1),
                     'bytes', b.bytes)
              from private.backup_runs b where b.status = 'ok' order by b.created_at desc limit 1),
           'null'::jsonb)
    into backup;
  begin
    execute $q$select coalesce(jsonb_agg(jsonb_build_object('name', j.jobname, 'active', j.active) order by j.jobname), '[]'::jsonb)
                 from cron.job j$q$ into cron_jobs;
  exception when others then
    cron_jobs := null;
  end;
  return jsonb_build_object('db', 'ok', 'at', now(), 'jobs', jobs, 'last_backup', backup, 'cron', cron_jobs);
end;
$$;

-- ---------- Прибирання ----------------------------------------------------------------------------
create or replace function private.purge_ops()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.rate_limit_counters where window_start < now() - interval '1 day';
  delete from private.ai_cost_alerts where created_at < now() - interval '90 days';
  delete from private.backup_runs where created_at < now() - interval '180 days';
$$;

-- ---------- Гранти й розклад ----------------------------------------------------------------------
revoke all on function private.rate_limit_rule(text) from public, anon, authenticated;
revoke all on function private.tg_llm_calls_cost_alert() from public, anon, authenticated;
revoke all on function private.purge_ops() from public, anon, authenticated;
revoke all on function public.consume_rate_limit(uuid, text) from public, anon;
revoke all on function public.bot_owner_recipients(uuid) from public, anon, authenticated;
revoke all on function public.ops_record_backup(text, bigint, text, text) from public, anon, authenticated;
revoke all on function public.ops_health() from public, anon, authenticated;
grant execute on function public.consume_rate_limit(uuid, text) to authenticated, service_role;
grant execute on function public.bot_owner_recipients(uuid) to service_role;
grant execute on function public.ops_record_backup(text, bigint, text, text) to service_role;
grant execute on function public.ops_health() to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('purge-ops', '53 3 * * *', $job$select private.purge_ops()$job$);
  end if;
end;
$$;
