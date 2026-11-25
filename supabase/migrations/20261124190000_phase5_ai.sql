-- Фаза 5: AI-парсер, голосові, навчання категорій, сповіщення про бюджети в Telegram.
--
-- * AI лише пропонує: кожен розпізнаний запис іде в чернетку бота (bot_drafts) і зберігається
--   тільки після «✅ Зберегти». Нових прав на запис транзакцій тут немає.
-- * merchant_rules — правила «слово/merchant → категорія», ОСОБИСТІ для кожного користувача:
--   створюються, коли користувач виправляє категорію в картці бота.
-- * llm_calls — журнал кожного виклику моделі (модель, токени, вартість, затримка, версія промпту,
--   чи прийняв користувач результат).
-- * Сповіщення про бюджети: тригер на транзакціях ставить задачу в private.jobs; бот (Edge Function)
--   забирає задачі, для кожного учасника з Telegram рахує бюджети ВІД ЙОГО ІМЕНІ (RLS: лише видимі
--   йому витрати) і шле алерт. Дедуплікація — budget_alerts (рівень раз на місяць, не частіше
--   1 разу на день на бюджет).

alter type public.transaction_source add value if not exists 'telegram_voice';

-- ---------- Навчання категорій (особисті правила) ---------------------------------------------
create table public.merchant_rules (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- нормалізоване слово або назва merchant у нижньому регістрі («кава», «нова пошта»)
  pattern text not null check (pattern = lower(pattern) and char_length(pattern) between 2 and 80),
  category_id uuid not null,
  source text not null default 'correction' check (source in ('correction', 'manual')),
  hits integer not null default 0 check (hits >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, user_id, pattern),
  foreign key (household_id, category_id) references public.categories (household_id, id) on delete cascade,
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade
);
create trigger merchant_rules_updated_at before update on public.merchant_rules
  for each row execute function private.tg_set_updated_at();

alter table public.merchant_rules enable row level security;
revoke all on public.merchant_rules from anon, authenticated;
grant select, delete on public.merchant_rules to authenticated;
grant insert (household_id, pattern, category_id, source) on public.merchant_rules to authenticated;
grant update (category_id, source, hits) on public.merchant_rules to authenticated;
grant all on public.merchant_rules to service_role;

create policy merchant_rules_select on public.merchant_rules for select to authenticated
  using (user_id = (select auth.uid()));
create policy merchant_rules_insert on public.merchant_rules for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy merchant_rules_update on public.merchant_rules for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy merchant_rules_delete on public.merchant_rules for delete to authenticated
  using (user_id = (select auth.uid()));

-- Запам'ятати виправлення: те саме слово → нова категорія (повторне виправлення переписує правило).
create or replace function public.learn_merchant_rule(
  p_household_id uuid,
  p_pattern text,
  p_category_id uuid
)
returns public.merchant_rules
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result public.merchant_rules;
begin
  if not exists (
    select 1 from public.categories c
     where c.id = p_category_id and c.household_id = p_household_id and c.deleted_at is null
  ) then
    raise exception 'Category not found' using errcode = 'P0002';
  end if;
  insert into public.merchant_rules as r (household_id, pattern, category_id, source)
  values (p_household_id, lower(btrim(p_pattern)), p_category_id, 'correction')
  on conflict (household_id, user_id, pattern)
  do update set category_id = excluded.category_id, source = 'correction'
  returning * into result;
  return result;
end;
$$;

-- Правило спрацювало (для статистики «скільки разів допомогло»).
create or replace function public.touch_merchant_rule(p_rule_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.merchant_rules r set hits = r.hits + 1 where r.id = p_rule_id;
$$;

-- ---------- Журнал викликів AI ----------------------------------------------------------------
create table public.llm_calls (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  purpose text not null check (purpose in ('parse_entry', 'transcribe')),
  provider text not null check (char_length(provider) between 1 and 40),
  model text not null check (char_length(model) between 1 and 80),
  prompt_version text check (char_length(prompt_version) <= 40),
  status text not null check (status in ('ok', 'invalid', 'error')),
  error text check (char_length(error) <= 500),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  audio_seconds numeric(8, 2) check (audio_seconds >= 0),
  cost_usd numeric(12, 6) not null default 0 check (cost_usd >= 0),
  latency_ms integer not null check (latency_ms >= 0),
  -- null — ще не вирішено; true — користувач зберіг; false — скасував
  accepted boolean,
  -- користувач змінив хоч одне поле перед збереженням
  corrected boolean,
  created_at timestamptz not null default now(),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade
);
create index llm_calls_household_created_idx on public.llm_calls (household_id, created_at desc);

alter table public.llm_calls enable row level security;
revoke all on public.llm_calls from anon, authenticated;
grant select on public.llm_calls to authenticated;
grant insert (household_id, purpose, provider, model, prompt_version, status, error, input_tokens,
              output_tokens, audio_seconds, cost_usd, latency_ms) on public.llm_calls to authenticated;
grant update (accepted, corrected) on public.llm_calls to authenticated;
grant all on public.llm_calls to service_role;

create policy llm_calls_select on public.llm_calls for select to authenticated
  using (user_id = (select auth.uid()));
create policy llm_calls_insert on public.llm_calls for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy llm_calls_update on public.llm_calls for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------- Налаштування сповіщень учасника ---------------------------------------------------
alter table public.profiles add column notify_budget_telegram boolean not null default true;
grant update (notify_budget_telegram) on public.profiles to authenticated;

drop function public.my_member_settings(uuid);
create function public.my_member_settings(p_household_id uuid)
returns table (
  role public.household_role,
  display_name text,
  default_account_id uuid,
  notify_budget_telegram boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.role, p.display_name, p.default_account_id, p.notify_budget_telegram
    from public.profiles p
   where p.household_id = p_household_id and p.user_id = (select auth.uid());
$$;

create or replace function public.set_budget_notifications(p_household_id uuid, p_enabled boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.profiles p set notify_budget_telegram = p_enabled
   where p.household_id = p_household_id and p.user_id = (select auth.uid());
  if not found then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
end;
$$;

-- ---------- Черга задач (сповіщення; далі — OCR чеків) ----------------------------------------
create table private.jobs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('budget_check')),
  household_id uuid references public.households (id) on delete cascade,
  payload jsonb not null default '{}'::jsonb,
  dedupe_key text,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
-- одна незабрана задача на ключ: кілька витрат поспіль → одна перевірка
create unique index jobs_pending_dedupe_uidx on private.jobs (dedupe_key) where status = 'pending';
create index jobs_ready_idx on private.jobs (kind, available_at) where status in ('pending', 'running');

-- Витрата з'явилась/змінилась/відновилась → перевірити бюджети household за її день.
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

create trigger transactions_budget_check after insert or update on public.transactions
  for each row execute function private.tg_enqueue_budget_check();

-- Забрати готові задачі (service_role). Задача, що «зависла» в running > 5 хв, береться знову.
create or replace function public.bot_claim_jobs(p_kind text, p_limit integer default 20)
returns table (id bigint, household_id uuid, payload jsonb, attempts integer)
language sql
security definer
set search_path = ''
as $$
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
  returning j.id, j.household_id, j.payload, j.attempts;
$$;

-- Завершити задачу: p_error = null — успіх; інакше повтор із затримкою (до 5 спроб).
create or replace function public.bot_finish_job(p_job_id bigint, p_error text default null)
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
  if p_error is null then
    update private.jobs set status = 'done', finished_at = now(), last_error = null where id = j.id;
  elsif j.attempts >= 5 or exists (
    select 1 from private.jobs o where o.dedupe_key = j.dedupe_key and o.status = 'pending'
  ) then
    -- вичерпано спроби, або вже є свіжа задача на той самий ключ
    update private.jobs set status = case when j.attempts >= 5 then 'failed' else 'done' end,
           finished_at = now(), last_error = left(p_error, 500) where id = j.id;
  else
    update private.jobs set status = 'pending', locked_at = null, last_error = left(p_error, 500),
           available_at = now() + j.attempts * interval '1 minute' where id = j.id;
  end if;
end;
$$;

-- Кому слати сповіщення household: учасники з активним Telegram і увімкненими алертами.
-- Приватний чат Telegram має id = telegram_user_id.
create or replace function public.bot_budget_recipients(p_household_id uuid)
returns table (user_id uuid, telegram_user_id bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p.user_id, l.telegram_user_id
    from public.profiles p
    join public.telegram_links l on l.user_id = p.user_id and l.status = 'active'
   where p.household_id = p_household_id and p.notify_budget_telegram;
$$;

-- ---------- Дедуплікація алертів --------------------------------------------------------------
create table public.budget_alerts (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  budget_id uuid not null,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- бюджетний місяць (перший день місяця-мітки)
  month date not null,
  level text not null check (level in ('warning', 'exceeded')),
  -- день household, коли надіслано
  local_date date not null,
  created_at timestamptz not null default now(),
  foreign key (household_id, budget_id) references public.budgets (household_id, id) on delete cascade,
  -- кожен рівень — один раз за бюджетний місяць
  unique (budget_id, user_id, month, level),
  -- і не частіше 1 разу на день на бюджет (SPEC M6)
  unique (budget_id, user_id, local_date)
);

alter table public.budget_alerts enable row level security;
revoke all on public.budget_alerts from anon, authenticated;
grant select on public.budget_alerts to authenticated;
grant insert (household_id, budget_id, month, level, local_date) on public.budget_alerts to authenticated;
grant all on public.budget_alerts to service_role;

create policy budget_alerts_select on public.budget_alerts for select to authenticated
  using (user_id = (select auth.uid()));
create policy budget_alerts_insert on public.budget_alerts for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));

-- true — алерт новий (треба надіслати); false — уже надсилали (рівень цього місяця або сьогодні).
create or replace function public.claim_budget_alert(
  p_budget_id uuid,
  p_month date,
  p_level text,
  p_local_date date
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  hid uuid;
begin
  select b.household_id into hid from public.budgets b where b.id = p_budget_id;
  if hid is null then
    raise exception 'Budget not found' using errcode = 'P0002';
  end if;
  insert into public.budget_alerts (household_id, budget_id, month, level, local_date)
  values (hid, p_budget_id, p_month, p_level, p_local_date)
  on conflict do nothing;
  return found;
end;
$$;

-- ---------- Розклад: «розбудити» Edge Function, якщо є задачі ---------------------------------
-- URL і секрет беруться з Supabase Vault (секрети `crab_notifier_url`, `crab_notifier_secret`,
-- див. docs/BOT.md). Без них або без pg_net — тихо нічого не робить: бот і так розбирає чергу
-- після кожного збереження.
create or replace function private.kick_notifier()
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
    select 1 from private.jobs j where j.status = 'pending' and j.available_at <= now()
  ) then
    return;
  end if;
  begin
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_url
      using 'crab_notifier_url';
    execute 'select decrypted_secret from vault.decrypted_secrets where name = $1' into v_secret
      using 'crab_notifier_secret';
  exception when others then
    return;
  end;
  if v_url is null or v_secret is null then
    return;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 20000)'
    using v_url, '{}'::jsonb,
          jsonb_build_object('content-type', 'application/json', 'x-crab-notifier-secret', v_secret);
end;
$$;

create or replace function private.purge_jobs(p_older_than interval default '7 days')
returns bigint
language sql
security definer
set search_path = ''
as $$
  with d as (
    delete from private.jobs
     where status in ('done', 'failed') and coalesce(finished_at, created_at) < now() - p_older_than
    returning 1)
  select count(*) from d;
$$;

-- ---------- Гранти й розклад ------------------------------------------------------------------
revoke all on function private.tg_enqueue_budget_check() from public, anon, authenticated;
revoke all on function private.kick_notifier() from public, anon, authenticated;
revoke all on function private.purge_jobs(interval) from public, anon, authenticated;
revoke all on function public.bot_claim_jobs(text, integer) from public, anon, authenticated;
revoke all on function public.bot_finish_job(bigint, text) from public, anon, authenticated;
revoke all on function public.bot_budget_recipients(uuid) from public, anon, authenticated;
grant execute on function public.bot_claim_jobs(text, integer) to service_role;
grant execute on function public.bot_finish_job(bigint, text) to service_role;
grant execute on function public.bot_budget_recipients(uuid) to service_role;

revoke all on function public.learn_merchant_rule(uuid, text, uuid) from public, anon;
revoke all on function public.touch_merchant_rule(uuid) from public, anon;
revoke all on function public.my_member_settings(uuid) from public, anon;
revoke all on function public.set_budget_notifications(uuid, boolean) from public, anon;
revoke all on function public.claim_budget_alert(uuid, date, text, date) from public, anon;
grant execute on function public.learn_merchant_rule(uuid, text, uuid) to authenticated, service_role;
grant execute on function public.touch_merchant_rule(uuid) to authenticated, service_role;
grant execute on function public.my_member_settings(uuid) to authenticated, service_role;
grant execute on function public.set_budget_notifications(uuid, boolean) to authenticated, service_role;
grant execute on function public.claim_budget_alert(uuid, date, text, date) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('purge-jobs', '47 3 * * *', $job$select private.purge_jobs()$job$);
    if exists (select 1 from pg_available_extensions where name = 'pg_net') then
      create extension if not exists pg_net;
      perform cron.schedule('kick-notifier', '* * * * *', $job$select private.kick_notifier()$job$);
    end if;
  end if;
end;
$$;
