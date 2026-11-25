-- Кешування: індекси гарячих аналітичних запитів, кеш однакових AI-розборів
-- (текст / фото чека) з TTL, прибирання прострочених рядків у purge-ops.
-- Рішення — SPEC §13, п. 75.

-- ---------- Індекси для аналітики і зведень місяця ------------------------------------------
-- Фільтр за рахунком + період (аналітика, список транзакцій рахунку).
create index if not exists transactions_account_period_idx
  on public.transactions (household_id, account_id, local_date)
  include (base_amount_minor, type, category_id, is_shared, user_id)
  where deleted_at is null;

-- Фільтр «лише цей учасник» за період (аналітика owner/member).
create index if not exists transactions_user_period_idx
  on public.transactions (household_id, user_id, local_date)
  where deleted_at is null;

-- Усі курси НБУ на дату (JS-кеш isolate і службові вибірки); точкові lookup
-- уже покриває fx_rates_uidx.
create index if not exists fx_rates_nbu_date_idx
  on public.fx_rates (rate_date, base_currency)
  where source = 'nbu' and household_id is null;

-- ---------- Кеш розбору AI -------------------------------------------------------------------
-- Ключ: користувач + household + призначення + хеш вмісту (нормалізований текст
-- або sha256 фото) + версія правил/каталогу + версія промпту + модель.
-- Так навчання категорій одним користувачем не віддає чужий результат іншому,
-- і зміна правила інвалідовує ключ. TTL — у expires_at.
create table public.ai_parse_cache (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  purpose text not null check (purpose in ('parse_entry', 'parse_receipt')),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  rules_version text not null check (rules_version ~ '^[0-9a-f]{64}$'),
  prompt_version text not null check (char_length(prompt_version) between 1 and 40),
  model text not null check (char_length(model) between 1 and 80),
  result jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > created_at),
  unique (user_id, household_id, purpose, content_hash, rules_version, prompt_version, model),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade
);
create index ai_parse_cache_expires_idx on public.ai_parse_cache (expires_at);
create index ai_parse_cache_lookup_idx
  on public.ai_parse_cache (user_id, household_id, purpose, content_hash);

alter table public.ai_parse_cache enable row level security;
revoke all on public.ai_parse_cache from anon, authenticated;
grant all on public.ai_parse_cache to service_role;

-- Читання/запис лише через RPC (не світимо чужі результати і не даємо прямий select).
create or replace function public.lookup_ai_parse_cache(
  p_household_id uuid,
  p_purpose text,
  p_content_hash text,
  p_rules_version text,
  p_prompt_version text,
  p_model text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  if p_purpose not in ('parse_entry', 'parse_receipt') then
    raise exception 'Unknown purpose %', p_purpose using errcode = '22023';
  end if;
  if not private.is_household_member(p_household_id) then
    raise exception 'Not a household member' using errcode = 'P0002';
  end if;
  -- definer: таблиця без грантів authenticated; фільтр завжди по auth.uid().
  select c.result into v
    from public.ai_parse_cache c
   where c.user_id = (select auth.uid())
     and c.household_id = p_household_id
     and c.purpose = p_purpose
     and c.content_hash = p_content_hash
     and c.rules_version = p_rules_version
     and c.prompt_version = p_prompt_version
     and c.model = p_model
     and c.expires_at > now();
  return v;
end;
$$;

create or replace function public.store_ai_parse_cache(
  p_household_id uuid,
  p_purpose text,
  p_content_hash text,
  p_rules_version text,
  p_prompt_version text,
  p_model text,
  p_result jsonb,
  p_ttl_sec integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_purpose not in ('parse_entry', 'parse_receipt') then
    raise exception 'Unknown purpose %', p_purpose using errcode = '22023';
  end if;
  if p_ttl_sec is null or p_ttl_sec < 60 or p_ttl_sec > 60 * 60 * 24 * 90 then
    raise exception 'Invalid TTL' using errcode = '22023';
  end if;
  if p_result is null then
    raise exception 'Result is required' using errcode = '22023';
  end if;
  if not private.is_household_member(p_household_id) then
    raise exception 'Not a household member' using errcode = 'P0002';
  end if;
  insert into public.ai_parse_cache as c (
    household_id, user_id, purpose, content_hash, rules_version, prompt_version, model, result, expires_at
  ) values (
    p_household_id, (select auth.uid()), p_purpose, p_content_hash, p_rules_version, p_prompt_version, p_model,
    p_result, now() + make_interval(secs => p_ttl_sec)
  )
  on conflict (user_id, household_id, purpose, content_hash, rules_version, prompt_version, model)
  do update set result = excluded.result, expires_at = excluded.expires_at, created_at = now();
end;
$$;

revoke all on function public.lookup_ai_parse_cache(uuid, text, text, text, text, text) from public, anon;
revoke all on function public.store_ai_parse_cache(uuid, text, text, text, text, text, jsonb, integer) from public, anon;
grant execute on function public.lookup_ai_parse_cache(uuid, text, text, text, text, text) to authenticated, service_role;
grant execute on function public.store_ai_parse_cache(uuid, text, text, text, text, text, jsonb, integer) to authenticated, service_role;

-- Прострочені рядки прибирає щоденний purge-ops (фаза 10).
create or replace function private.purge_ops()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from private.rate_limit_counters where window_start < now() - interval '1 day';
  delete from private.ai_cost_alerts where created_at < now() - interval '90 days';
  delete from private.backup_runs where created_at < now() - interval '180 days';
  delete from public.ai_parse_cache where expires_at < now();
$$;
