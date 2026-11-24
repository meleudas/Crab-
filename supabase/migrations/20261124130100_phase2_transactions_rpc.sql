-- =====================================================================================
-- Фаза 2 (2/2): RPC для транзакцій (create / update / delete / undo) і зведення за період.
--
-- RPC виконуються з правами викликача (security invoker), тож RLS і гранти діють як для
-- прямих запитів; RPC лише заповнюють похідні поля (local_date, base_amount_minor, FX-знімок)
-- і дають ідемпотентність. Undo — security definer, бо читає audit_log (його бачить лише owner),
-- але з явною перевіркою «це моя дія, не старша за вікно undo».
-- =====================================================================================

-- Банківське округлення (half-even) до цілого — як DEFAULT_ROUNDING у @crab/core.
create or replace function private.round_half_even(p_value numeric)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
    when abs(p_value - trunc(p_value)) = 0.5
      then (trunc(p_value) + case when mod(trunc(p_value), 2) = 0 then 0 else sign(p_value) end)::bigint
    else round(p_value)::bigint
  end;
$$;

-- Курс на дату: спершу ручний курс household на цю дату, далі НБУ на дату або найближчий
-- попередній (до 7 днів — вихідні/свята). Повертає курс «to за 1 from» (з урахуванням інверсії).
create or replace function private.find_fx_rate(
  p_household_id uuid,
  p_from char(3),
  p_to char(3),
  p_date date
)
returns table (rate numeric, source public.fx_rate_source, rate_date date)
language sql
stable
set search_path = ''
as $$
  select case when r.base_currency = p_from then r.rate else 1 / r.rate end, r.source, r.rate_date
    from public.fx_rates r
   where ((r.base_currency = p_from and r.quote_currency = p_to)
          or (r.base_currency = p_to and r.quote_currency = p_from))
     and ((r.source = 'manual' and r.household_id = p_household_id and r.rate_date = p_date)
          or (r.source = 'nbu' and r.household_id is null
              and r.rate_date between p_date - 7 and p_date))
   order by (r.source = 'manual') desc, r.rate_date desc, (r.base_currency = p_from) desc
   limit 1;
$$;

-- Сума в базовій валюті за курсом (to за 1 from), з урахуванням мінімальних одиниць валют.
create or replace function private.convert_minor(p_amount bigint, p_rate numeric, p_from char(3), p_to char(3))
returns bigint
language sql
stable
set search_path = ''
as $$
  select private.round_half_even(
    p_amount * p_rate * power(10::numeric, (select t.minor_units from public.currencies t where t.code = p_to)
                                          - (select f.minor_units from public.currencies f where f.code = p_from)));
$$;

-- ---------- create_transaction ---------------------------------------------------------
create or replace function public.create_transaction(
  p_household_id uuid,
  p_account_id uuid,
  p_type public.transaction_type,
  p_amount_minor bigint,
  p_occurred_at timestamptz default now(),
  p_local_date date default null,
  p_category_id uuid default null,
  p_merchant text default null,
  p_note text default null,
  p_is_shared boolean default true,
  p_source public.transaction_source default 'manual',
  p_raw_input text default null,
  p_idempotency_key text default null,
  p_fx_rate numeric default null,
  p_fx_rate_source public.fx_rate_source default null,
  p_base_amount_minor bigint default null
)
returns public.transactions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  hh record;
  acc_currency char(3);
  ldate date;
  v_rate numeric;
  v_source public.fx_rate_source;
  v_rate_date date;
  result public.transactions;
begin
  if p_idempotency_key is not null then
    select * into result from public.transactions t
     where t.household_id = p_household_id and t.idempotency_key = p_idempotency_key;
    if found then
      return result; -- повторна доставка: повертаємо вже створену транзакцію
    end if;
  end if;

  select h.base_currency, h.time_zone into hh from public.households h where h.id = p_household_id;
  if hh.time_zone is null then
    raise exception 'Household not found' using errcode = 'P0002';
  end if;
  select a.currency into acc_currency from public.accounts a
   where a.id = p_account_id and a.household_id = p_household_id and a.deleted_at is null;
  if acc_currency is null then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;

  ldate := coalesce(p_local_date, (p_occurred_at at time zone hh.time_zone)::date);

  if acc_currency <> hh.base_currency then
    if p_fx_rate is not null then
      v_rate := p_fx_rate;
      v_source := coalesce(p_fx_rate_source, 'manual');
      v_rate_date := ldate;
    else
      select r.rate, r.source, r.rate_date into v_rate, v_source, v_rate_date
        from private.find_fx_rate(p_household_id, acc_currency, hh.base_currency, ldate) r;
      if v_rate is null then
        raise exception 'No % → % exchange rate for %; provide a manual rate', acc_currency, hh.base_currency, ldate
          using errcode = 'P0002', hint = 'fx_rate_missing';
      end if;
    end if;
  end if;

  insert into public.transactions (
    household_id, account_id, type, amount_minor, currency, base_amount_minor,
    fx_rate, fx_rate_source, fx_rate_date, occurred_at, local_date, category_id,
    merchant, note, is_shared, source, raw_input, idempotency_key, user_id
  ) values (
    p_household_id, p_account_id, p_type, p_amount_minor, acc_currency,
    case when v_rate is null then p_amount_minor
         else coalesce(p_base_amount_minor, private.convert_minor(p_amount_minor, v_rate, acc_currency, hh.base_currency)) end,
    v_rate, v_source, v_rate_date, p_occurred_at, ldate, p_category_id,
    nullif(btrim(p_merchant), ''), nullif(btrim(p_note), ''), p_is_shared, p_source, p_raw_input,
    p_idempotency_key, (select auth.uid())
  )
  returning * into result;
  return result;
end;
$$;

-- ---------- update_transaction (patch jsonb) ------------------------------------------
-- Дозволені ключі: account_id, type, amount_minor, occurred_at, local_date, category_id,
-- merchant, note, is_shared, fx_rate, fx_rate_source. Ключ із null очищає nullable-поле.
-- При зміні суми/рахунку/дати перераховуються local_date (якщо не передана) і FX-знімок.
create or replace function public.update_transaction(p_transaction_id uuid, p_patch jsonb)
returns public.transactions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  cur public.transactions;
  nxt public.transactions;
  hh record;
  acc_currency char(3);
  fx record;
  allowed constant text[] := array['account_id', 'type', 'amount_minor', 'occurred_at', 'local_date',
                                   'category_id', 'merchant', 'note', 'is_shared', 'fx_rate', 'fx_rate_source'];
  k text;
  result public.transactions;
begin
  for k in select jsonb_object_keys(coalesce(p_patch, '{}'::jsonb)) loop
    if not k = any (allowed) then
      raise exception 'Field % cannot be updated', k using errcode = '42501';
    end if;
  end loop;

  select * into cur from public.transactions t where t.id = p_transaction_id and t.deleted_at is null;
  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;
  select h.base_currency, h.time_zone into hh from public.households h where h.id = cur.household_id;

  nxt := jsonb_populate_record(cur, p_patch);
  nxt.merchant := nullif(btrim(nxt.merchant), '');
  nxt.note := nullif(btrim(nxt.note), '');

  if p_patch ? 'occurred_at' and not p_patch ? 'local_date' then
    nxt.local_date := (nxt.occurred_at at time zone hh.time_zone)::date;
  end if;

  select a.currency into acc_currency from public.accounts a
   where a.id = nxt.account_id and a.household_id = cur.household_id and a.deleted_at is null;
  if acc_currency is null then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  nxt.currency := acc_currency;

  if acc_currency = hh.base_currency then
    nxt.fx_rate := null; nxt.fx_rate_source := null; nxt.fx_rate_date := null;
    nxt.base_amount_minor := nxt.amount_minor;
  elsif p_patch ? 'fx_rate' and nxt.fx_rate is not null then
    nxt.fx_rate_source := coalesce(nxt.fx_rate_source, 'manual');
    nxt.fx_rate_date := nxt.local_date;
    nxt.base_amount_minor := private.convert_minor(nxt.amount_minor, nxt.fx_rate, acc_currency, hh.base_currency);
  elsif nxt.account_id is distinct from cur.account_id or nxt.local_date is distinct from cur.local_date
        or nxt.fx_rate is null then
    select r.rate, r.source, r.rate_date into fx
      from private.find_fx_rate(cur.household_id, acc_currency, hh.base_currency, nxt.local_date) r;
    if fx.rate is null then
      raise exception 'No % → % exchange rate for %; provide a manual rate', acc_currency, hh.base_currency, nxt.local_date
        using errcode = 'P0002', hint = 'fx_rate_missing';
    end if;
    nxt.fx_rate := fx.rate; nxt.fx_rate_source := fx.source; nxt.fx_rate_date := fx.rate_date;
    nxt.base_amount_minor := private.convert_minor(nxt.amount_minor, fx.rate, acc_currency, hh.base_currency);
  else
    nxt.base_amount_minor := private.convert_minor(nxt.amount_minor, nxt.fx_rate, acc_currency, hh.base_currency);
  end if;

  update public.transactions t set
    account_id = nxt.account_id, type = nxt.type, amount_minor = nxt.amount_minor, currency = nxt.currency,
    base_amount_minor = nxt.base_amount_minor, fx_rate = nxt.fx_rate, fx_rate_source = nxt.fx_rate_source,
    fx_rate_date = nxt.fx_rate_date, occurred_at = nxt.occurred_at, local_date = nxt.local_date,
    category_id = nxt.category_id, merchant = nxt.merchant, note = nxt.note, is_shared = nxt.is_shared
   where t.id = cur.id
  returning * into result;
  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;
  return result;
end;
$$;

-- ---------- delete_transaction (soft) -------------------------------------------------
create or replace function public.delete_transaction(p_transaction_id uuid)
returns public.transactions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result public.transactions;
begin
  update public.transactions t set deleted_at = now()
   where t.id = p_transaction_id and t.deleted_at is null
  returning * into result;
  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;
  return result;
end;
$$;

-- ---------- Undo (SPEC M12): на базі deleted_at + audit_log ---------------------------
-- Вікно undo — 15 хв (SPEC вимагає мінімум 10).
create or replace function private.undo_window()
returns interval language sql immutable set search_path = '' as $$ select interval '15 minutes' $$;

create or replace function private.undo_audit_entry(p_audit_id bigint)
returns public.transactions
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.audit_log;
  latest bigint;
  prev public.transactions;
  result public.transactions;
begin
  select * into a from public.audit_log where id = p_audit_id;
  if not found or a.entity_type <> 'transactions' or a.actor_user_id is distinct from (select auth.uid())
     or not private.is_household_member(a.household_id) then
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  if a.created_at < now() - private.undo_window() then
    raise exception 'Undo window has passed' using errcode = 'P0002', hint = 'undo_expired';
  end if;
  select max(l.id) into latest from public.audit_log l
   where l.entity_type = 'transactions' and l.entity_id = a.entity_id;
  if latest <> a.id then
    raise exception 'Transaction was changed after this action' using errcode = '40001', hint = 'undo_conflict';
  end if;

  if a.action in ('insert', 'restore') then
    update public.transactions set deleted_at = now() where id = a.entity_id returning * into result;
  elsif a.action = 'soft_delete' then
    update public.transactions set deleted_at = null where id = a.entity_id returning * into result;
  elsif a.action = 'update' then
    prev := jsonb_populate_record(null::public.transactions, a.before);
    update public.transactions t set
      account_id = prev.account_id, type = prev.type, amount_minor = prev.amount_minor, currency = prev.currency,
      base_amount_minor = prev.base_amount_minor, fx_rate = prev.fx_rate, fx_rate_source = prev.fx_rate_source,
      fx_rate_date = prev.fx_rate_date, occurred_at = prev.occurred_at, local_date = prev.local_date,
      category_id = prev.category_id, merchant = prev.merchant, note = prev.note, is_shared = prev.is_shared,
      deleted_at = prev.deleted_at
     where t.id = a.entity_id
    returning * into result;
  else
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  return result;
end;
$$;

-- Скасувати останню зміну конкретної транзакції (кнопка «Скасувати» у тості).
create or replace function public.undo_transaction(p_transaction_id uuid)
returns public.transactions
language plpgsql
security definer
set search_path = ''
as $$
declare
  last_id bigint;
begin
  -- Моя остання дія з цією транзакцією; якщо після неї були інші зміни — конфлікт (40001).
  select max(l.id) into last_id from public.audit_log l
   where l.entity_type = 'transactions' and l.entity_id = p_transaction_id
     and l.actor_user_id = (select auth.uid());
  if last_id is null then
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  return private.undo_audit_entry(last_id);
end;
$$;

-- Скасувати мою останню дію з транзакціями в household (команда /undo у боті).
create or replace function public.undo_last_action(p_household_id uuid)
returns public.transactions
language plpgsql
security definer
set search_path = ''
as $$
declare
  last_id bigint;
begin
  select max(l.id) into last_id from public.audit_log l
   where l.household_id = p_household_id and l.entity_type = 'transactions'
     and l.actor_user_id = (select auth.uid()) and l.created_at >= now() - private.undo_window();
  if last_id is null then
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  return private.undo_audit_entry(last_id);
end;
$$;

-- ---------- Зведення за період (SPEC M9): рахує БД, не UI ----------------------------
-- security invoker: учасник отримує суми лише з тих транзакцій, які він бачить (RLS),
-- тож зведення завжди збігається зі списком транзакцій на екрані.
create or replace function public.period_summary(
  p_household_id uuid,
  p_from date,
  p_to date,
  p_account_id uuid default null,
  p_is_shared boolean default null
)
returns table (type public.transaction_type, category_id uuid, total_minor bigint, tx_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select t.type, t.category_id, sum(t.base_amount_minor)::bigint, count(*)
    from public.transactions t
   where t.household_id = p_household_id and t.deleted_at is null
     and t.local_date >= p_from and t.local_date < p_to
     and (p_account_id is null or t.account_id = p_account_id)
     and (p_is_shared is null or t.is_shared = p_is_shared)
   group by t.type, t.category_id;
$$;

-- ---------- Гранти ---------------------------------------------------------------------
revoke all on function private.round_half_even(numeric) from public, anon, authenticated;
revoke all on function private.find_fx_rate(uuid, char, char, date) from public, anon;
revoke all on function private.convert_minor(bigint, numeric, char, char) from public, anon;
revoke all on function private.undo_audit_entry(bigint) from public, anon, authenticated;
revoke all on function private.undo_window() from public, anon;
-- Ці хелпери викликаються з invoker-RPC, тож authenticated потрібен execute.
grant execute on function private.round_half_even(numeric) to authenticated;
grant execute on function private.find_fx_rate(uuid, char, char, date) to authenticated;
grant execute on function private.convert_minor(bigint, numeric, char, char) to authenticated;
grant execute on function private.undo_window() to authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.create_transaction(uuid, uuid, public.transaction_type, bigint, timestamptz, date, uuid, text, text, boolean, public.transaction_source, text, text, numeric, public.fx_rate_source, bigint)',
    'public.update_transaction(uuid, jsonb)',
    'public.delete_transaction(uuid)',
    'public.undo_transaction(uuid)',
    'public.undo_last_action(uuid)',
    'public.period_summary(uuid, date, date, uuid, boolean)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end;
$$;
