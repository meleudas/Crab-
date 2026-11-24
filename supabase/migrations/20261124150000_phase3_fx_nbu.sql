-- Фаза 3: мультивалютність (базова) і щоденний імпорт курсів НБУ.
--
-- Рішення (SPEC §13):
--   * курси НБУ імпортуються автоматично раз на день;
--   * на вихідні/свята (і якщо імпорт ще не відбувся) береться останній опублікований курс
--     (найпізніший rate_date <= дати операції), без обмеження «вікна»;
--   * загальний баланс рахунків — у базовій валюті household за курсом НБУ.
--
-- НБУ публікує курси гривні (X → UAH). Пари без гривні (наприклад, EUR → USD для household
-- з базовою USD) рахуються крос-курсом через UAH.

insert into public.currencies (code, minor_units, name_uk) values
  ('EUR', 2, 'Євро');

-- ---------- Пошук курсу ----------------------------------------------------------------
-- Прямий курс НБУ «from → to» на дату: останній опублікований (rate_date <= p_date).
create or replace function private.find_nbu_rate(p_from char(3), p_to char(3), p_date date)
returns table (rate numeric, rate_date date)
language plpgsql
stable
set search_path = ''
as $$
declare
  r_from numeric; d_from date;
  r_to numeric; d_to date;
begin
  if p_from = p_to then
    return query select 1::numeric, p_date;
    return;
  end if;
  -- курс X → UAH (UAH → UAH = 1)
  if p_from = 'UAH' then
    r_from := 1; d_from := p_date;
  else
    select r.rate, r.rate_date into r_from, d_from from public.fx_rates r
     where r.source = 'nbu' and r.household_id is null and r.base_currency = p_from and r.quote_currency = 'UAH'
       and r.rate_date <= p_date
     order by r.rate_date desc limit 1;
  end if;
  if p_to = 'UAH' then
    r_to := 1; d_to := p_date;
  else
    select r.rate, r.rate_date into r_to, d_to from public.fx_rates r
     where r.source = 'nbu' and r.household_id is null and r.base_currency = p_to and r.quote_currency = 'UAH'
       and r.rate_date <= p_date
     order by r.rate_date desc limit 1;
  end if;
  if r_from is null or r_to is null then
    return;
  end if;
  -- крос-курс: (from → UAH) / (to → UAH); точність numeric(20,10) як у fx_rates
  return query select round(r_from / r_to, 10), least(d_from, d_to);
end;
$$;

-- Курс для НОВОЇ операції: ручний курс household на саму дату має пріоритет, інакше НБУ.
create or replace function private.find_fx_rate(
  p_household_id uuid,
  p_from char(3),
  p_to char(3),
  p_date date
)
returns table (rate numeric, source public.fx_rate_source, rate_date date)
language plpgsql
stable
set search_path = ''
as $$
begin
  return query
  select case when r.base_currency = p_from then r.rate else round(1 / r.rate, 10) end,
         r.source, r.rate_date
    from public.fx_rates r
   where r.source = 'manual' and r.household_id = p_household_id and r.rate_date = p_date
     and ((r.base_currency = p_from and r.quote_currency = p_to)
          or (r.base_currency = p_to and r.quote_currency = p_from))
   order by (r.base_currency = p_from) desc
   limit 1;
  if found then
    return;
  end if;
  return query select n.rate, 'nbu'::public.fx_rate_source, n.rate_date
                 from private.find_nbu_rate(p_from, p_to, p_date) n;
end;
$$;

-- Курс для ОЦІНКИ балансу (net worth): НБУ; якщо НБУ-курсу ще немає — останній ручний курс household.
create or replace function private.valuation_rate(
  p_household_id uuid,
  p_from char(3),
  p_to char(3),
  p_date date
)
returns table (rate numeric, source public.fx_rate_source, rate_date date)
language plpgsql
stable
set search_path = ''
as $$
begin
  return query select n.rate, 'nbu'::public.fx_rate_source, n.rate_date
                 from private.find_nbu_rate(p_from, p_to, p_date) n;
  if found then
    return;
  end if;
  return query
  select case when r.base_currency = p_from then r.rate else round(1 / r.rate, 10) end,
         r.source, r.rate_date
    from public.fx_rates r
   where r.source = 'manual' and r.household_id = p_household_id and r.rate_date <= p_date
     and ((r.base_currency = p_from and r.quote_currency = p_to)
          or (r.base_currency = p_to and r.quote_currency = p_from))
   order by r.rate_date desc, (r.base_currency = p_from) desc
   limit 1;
end;
$$;

-- ---------- Оцінка рахунків у базовій валюті -------------------------------------------
-- Баланс кожного рахунку в його валюті + у базовій валюті household за курсом на p_on
-- (за замовчуванням — сьогодні в таймзоні household). Якщо курсу немає, base_balance_minor = null.
-- security definer з перевіркою членства — як account_balances (баланс не залежить від того, хто дивиться).
create or replace function public.account_valuations(p_household_id uuid, p_on date default null)
returns table (
  account_id uuid,
  currency char(3),
  balance_minor bigint,
  base_currency char(3),
  base_balance_minor bigint,
  fx_rate numeric,
  fx_rate_source public.fx_rate_source,
  fx_rate_date date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  hh record;
  on_date date;
begin
  if not private.is_household_member(p_household_id) then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
  select h.base_currency, h.time_zone into hh from public.households h where h.id = p_household_id;
  on_date := coalesce(p_on, (now() at time zone hh.time_zone)::date);
  return query
  select b.account_id, b.currency, b.balance_minor, hh.base_currency,
         case when b.currency = hh.base_currency then b.balance_minor
              when r.rate is null then null
              else private.convert_minor(b.balance_minor, r.rate, b.currency, hh.base_currency) end,
         case when b.currency = hh.base_currency then null else r.rate end,
         case when b.currency = hh.base_currency then null else r.source end,
         case when b.currency = hh.base_currency then null else r.rate_date end
    from public.account_balances(p_household_id) b
    left join lateral (
      select v.rate, v.source, v.rate_date
        from private.valuation_rate(p_household_id, b.currency, hh.base_currency, on_date) v
       where b.currency <> hh.base_currency
    ) r on true;
end;
$$;

-- ---------- Імпорт курсів НБУ ----------------------------------------------------------
-- Формат API НБУ (https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json):
--   [{"r030":840,"txt":"Долар США","rate":41.2345,"cc":"USD","exchangedate":"24.11.2026"}, …]
-- Імпортуються лише валюти з public.currencies. Повторний імпорт тієї ж дати оновлює курс.
create or replace function private.ingest_nbu_rates(p_payload jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if jsonb_typeof(p_payload) <> 'array' then
    raise exception 'NBU payload must be a JSON array' using errcode = '22023';
  end if;
  insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source, created_by)
  select null, upper(e ->> 'cc'), 'UAH', (e ->> 'rate')::numeric, to_date(e ->> 'exchangedate', 'DD.MM.YYYY'), 'nbu', null
    from jsonb_array_elements(p_payload) e
   where upper(e ->> 'cc') in (select c.code from public.currencies c where c.code <> 'UAH')
     and (e ->> 'rate')::numeric > 0
  on conflict (base_currency, quote_currency, rate_date, source, household_id)
  do update set rate = excluded.rate;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Журнал запитів до НБУ (через pg_net запит асинхронний: відповідь обробляється окремим кроком).
create table private.nbu_import_log (
  id bigint generated always as identity primary key,
  request_id bigint,
  requested_for date,
  requested_at timestamptz not null default now(),
  processed_at timestamptz,
  status_code integer,
  imported integer,
  error text
);

-- Надіслати запит до API НБУ (p_date = null → курси на сьогодні). Потрібен pg_net.
create or replace function private.request_nbu_rates(p_date date default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  url text := 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json';
  req bigint;
begin
  if p_date is not null then
    url := url || '&date=' || to_char(p_date, 'YYYYMMDD');
  end if;
  execute 'select net.http_get($1, timeout_milliseconds => 20000)' into req using url;
  insert into private.nbu_import_log (request_id, requested_for) values (req, p_date);
  return req;
end;
$$;

-- Обробити відповіді pg_net на надіслані запити (ідемпотентно).
create or replace function private.process_nbu_responses()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  l record;
  resp record;
  total integer := 0;
  n integer;
begin
  for l in select * from private.nbu_import_log where processed_at is null and request_id is not null order by id loop
    execute 'select status_code, content, error_msg from net._http_response where id = $1' into resp using l.request_id;
    if resp is null then
      -- ще немає відповіді; через годину вважаємо запит втраченим
      if l.requested_at < now() - interval '1 hour' then
        update private.nbu_import_log set processed_at = now(), error = 'no response' where id = l.id;
      end if;
      continue;
    end if;
    begin
      if resp.status_code = 200 then
        n := private.ingest_nbu_rates(resp.content::jsonb);
        total := total + n;
        update private.nbu_import_log set processed_at = now(), status_code = resp.status_code, imported = n where id = l.id;
      else
        update private.nbu_import_log set processed_at = now(), status_code = resp.status_code,
               error = coalesce(resp.error_msg, left(resp.content, 500)) where id = l.id;
      end if;
    exception when others then
      update private.nbu_import_log set processed_at = now(), status_code = resp.status_code, error = sqlerrm where id = l.id;
    end;
  end loop;
  return total;
end;
$$;

revoke all on function private.find_nbu_rate(char, char, date) from public, anon;
revoke all on function private.valuation_rate(uuid, char, char, date) from public, anon, authenticated;
revoke all on function private.ingest_nbu_rates(jsonb) from public, anon, authenticated;
revoke all on function private.request_nbu_rates(date) from public, anon, authenticated;
revoke all on function private.process_nbu_responses() from public, anon, authenticated;
grant execute on function private.find_nbu_rate(char, char, date) to authenticated;
grant execute on function private.find_fx_rate(uuid, char, char, date) to authenticated;
revoke execute on function public.account_valuations(uuid, date) from public, anon;
grant execute on function public.account_valuations(uuid, date) to authenticated, service_role;

-- ---------- Розклад --------------------------------------------------------------------
-- НБУ встановлює курс на наступний робочий день по обіді. Щодня о 14:30 UTC (16:30 Київ)
-- запитуємо курс на завтра, о 06:00 UTC — на сьогодні (страховка, якщо вчорашній запит не вдався).
-- Відповіді обробляються кожні 10 хвилин. Без pg_net/pg_cron (self-hosted Postgres) — див. docs/DATA_MODEL.md.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net')
     and exists (select 1 from pg_extension where extname = 'pg_cron') then
    create extension if not exists pg_net;
    perform cron.schedule('nbu-rates-tomorrow', '30 14 * * *',
                          $job$select private.request_nbu_rates(((now() at time zone 'Europe/Kyiv')::date + 1))$job$);
    perform cron.schedule('nbu-rates-today', '0 6 * * *', $job$select private.request_nbu_rates()$job$);
    perform cron.schedule('nbu-rates-process', '*/10 * * * *', $job$select private.process_nbu_responses()$job$);
  else
    raise notice 'pg_net/pg_cron are not available, schedule NBU import externally';
  end if;
exception when others then
  raise notice 'NBU import schedule was not created: %', sqlerrm;
end;
$$;
