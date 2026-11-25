-- Фаза 3: перекази між рахунками через RPC (як транзакції у фазі 2).
--
-- Переказ — не дохід і не витрата: period_summary/budget_status його не бачать, баланси враховують.
-- Між різними валютами зберігаються обидві суми і курс (to за 1 from) як знімок на дату:
--   * задано суму зарахування → курс = to / from (ручний);
--   * задано курс → сума зарахування = from × курс (ручний);
--   * нічого не задано → курс з private.find_fx_rate (ручний household на дату або НБУ).

-- Курс «to за 1 from» з двох сум у мінімальних одиницях.
create or replace function private.rate_from_amounts(p_from bigint, p_to bigint, p_from_cur char(3), p_to_cur char(3))
returns numeric
language sql
stable
set search_path = ''
as $$
  select round((p_to::numeric / p_from::numeric)
               * power(10::numeric, (select f.minor_units from public.currencies f where f.code = p_from_cur)
                                    - (select t.minor_units from public.currencies t where t.code = p_to_cur)), 10);
$$;

-- Заповнює валютну частину переказу (to_amount, fx_rate, fx_rate_source).
-- p_explicit_to / p_explicit_rate — те, що явно задав користувач у цьому запиті.
create or replace function private.price_transfer(
  inout tr public.transfers,
  p_explicit_to boolean,
  p_explicit_rate boolean
)
language plpgsql
stable
set search_path = ''
as $$
declare
  from_cur char(3);
  to_cur char(3);
  fx record;
begin
  select a.currency into from_cur from public.accounts a
   where a.id = tr.from_account_id and a.household_id = tr.household_id and a.deleted_at is null;
  select a.currency into to_cur from public.accounts a
   where a.id = tr.to_account_id and a.household_id = tr.household_id and a.deleted_at is null;
  if from_cur is null or to_cur is null then
    raise exception 'Account not found' using errcode = 'P0002';
  end if;
  if tr.from_account_id = tr.to_account_id then
    raise exception 'Cannot transfer to the same account' using errcode = '22023';
  end if;
  if tr.from_amount_minor is null or tr.from_amount_minor <= 0 then
    raise exception 'Transfer amount must be positive' using errcode = '22023';
  end if;

  if from_cur = to_cur then
    if p_explicit_to and tr.to_amount_minor is distinct from tr.from_amount_minor then
      raise exception 'Same-currency transfer must have equal amounts' using errcode = '22023';
    end if;
    tr.to_amount_minor := tr.from_amount_minor;
    tr.fx_rate := null;
    tr.fx_rate_source := null;
  elsif p_explicit_to and tr.to_amount_minor is not null then
    if tr.to_amount_minor <= 0 then
      raise exception 'Transfer amount must be positive' using errcode = '22023';
    end if;
    tr.fx_rate := private.rate_from_amounts(tr.from_amount_minor, tr.to_amount_minor, from_cur, to_cur);
    tr.fx_rate_source := 'manual';
  elsif p_explicit_rate and tr.fx_rate is not null then
    if tr.fx_rate <= 0 then
      raise exception 'FX rate must be positive' using errcode = '22023';
    end if;
    tr.to_amount_minor := private.convert_minor(tr.from_amount_minor, tr.fx_rate, from_cur, to_cur);
    tr.fx_rate_source := 'manual';
  elsif tr.fx_rate is not null and tr.fx_rate_source = 'manual' then
    -- редагування без нового курсу: зберігаємо ручний курс, перераховуємо суму зарахування
    tr.to_amount_minor := private.convert_minor(tr.from_amount_minor, tr.fx_rate, from_cur, to_cur);
  else
    select r.rate, r.source into fx from private.find_fx_rate(tr.household_id, from_cur, to_cur, tr.local_date) r;
    if fx.rate is null then
      raise exception 'No % → % exchange rate for %; provide a rate or the received amount', from_cur, to_cur, tr.local_date
        using errcode = 'P0002', hint = 'fx_rate_missing';
    end if;
    tr.fx_rate := fx.rate;
    tr.fx_rate_source := fx.source;
    tr.to_amount_minor := private.convert_minor(tr.from_amount_minor, fx.rate, from_cur, to_cur);
  end if;
  if tr.to_amount_minor <= 0 then
    raise exception 'Received amount rounds to zero' using errcode = '22023';
  end if;
end;
$$;

-- ---------- create_transfer ------------------------------------------------------------
create or replace function public.create_transfer(
  p_household_id uuid,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_from_amount_minor bigint,
  p_to_amount_minor bigint default null,
  p_fx_rate numeric default null,
  p_occurred_at timestamptz default now(),
  p_local_date date default null,
  p_note text default null,
  p_source public.transaction_source default 'manual',
  p_raw_input text default null,
  p_idempotency_key text default null
)
returns public.transfers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  tz text;
  tr public.transfers;
  result public.transfers;
begin
  if p_idempotency_key is not null then
    select * into result from public.transfers t
     where t.household_id = p_household_id and t.idempotency_key = p_idempotency_key;
    if found then
      return result;
    end if;
  end if;
  select h.time_zone into tz from public.households h where h.id = p_household_id;
  if tz is null then
    raise exception 'Household not found' using errcode = 'P0002';
  end if;

  tr.household_id := p_household_id;
  tr.from_account_id := p_from_account_id;
  tr.to_account_id := p_to_account_id;
  tr.from_amount_minor := p_from_amount_minor;
  tr.to_amount_minor := p_to_amount_minor;
  tr.fx_rate := p_fx_rate;
  tr.occurred_at := coalesce(p_occurred_at, now());
  tr.local_date := coalesce(p_local_date, (tr.occurred_at at time zone tz)::date);
  tr := private.price_transfer(tr, p_to_amount_minor is not null, p_fx_rate is not null);

  insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor, to_amount_minor,
                                fx_rate, fx_rate_source, occurred_at, local_date, note, source, raw_input,
                                idempotency_key, user_id)
  values (tr.household_id, tr.from_account_id, tr.to_account_id, tr.from_amount_minor, tr.to_amount_minor,
          tr.fx_rate, tr.fx_rate_source, tr.occurred_at, tr.local_date, nullif(btrim(p_note), ''),
          coalesce(p_source, 'manual'), p_raw_input, p_idempotency_key, (select auth.uid()))
  returning * into result;
  return result;
end;
$$;

-- ---------- update_transfer ------------------------------------------------------------
create or replace function public.update_transfer(p_transfer_id uuid, p_patch jsonb)
returns public.transfers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  cur public.transfers;
  nxt public.transfers;
  tz text;
  allowed constant text[] := array['from_account_id', 'to_account_id', 'from_amount_minor', 'to_amount_minor',
                                   'fx_rate', 'occurred_at', 'local_date', 'note'];
  k text;
  result public.transfers;
begin
  for k in select jsonb_object_keys(coalesce(p_patch, '{}'::jsonb)) loop
    if not k = any (allowed) then
      raise exception 'Field % cannot be updated', k using errcode = '42501';
    end if;
  end loop;
  select * into cur from public.transfers t where t.id = p_transfer_id and t.deleted_at is null;
  if not found then
    raise exception 'Transfer not found' using errcode = 'P0002';
  end if;
  select h.time_zone into tz from public.households h where h.id = cur.household_id;

  nxt := jsonb_populate_record(cur, p_patch);
  nxt.note := nullif(btrim(nxt.note), '');
  if p_patch ? 'occurred_at' and not p_patch ? 'local_date' then
    nxt.local_date := (nxt.occurred_at at time zone tz)::date;
  end if;
  -- Змінились рахунки або дата без нового курсу → курс НБУ/ручний на нову дату шукаємо заново.
  if not (p_patch ? 'fx_rate' or p_patch ? 'to_amount_minor')
     and (nxt.from_account_id is distinct from cur.from_account_id
          or nxt.to_account_id is distinct from cur.to_account_id
          or (nxt.local_date is distinct from cur.local_date and cur.fx_rate_source = 'nbu')) then
    nxt.fx_rate := null;
    nxt.fx_rate_source := null;
  end if;
  nxt := private.price_transfer(nxt, p_patch ? 'to_amount_minor', p_patch ? 'fx_rate');

  update public.transfers t set
    from_account_id = nxt.from_account_id, to_account_id = nxt.to_account_id,
    from_amount_minor = nxt.from_amount_minor, to_amount_minor = nxt.to_amount_minor,
    fx_rate = nxt.fx_rate, fx_rate_source = nxt.fx_rate_source,
    occurred_at = nxt.occurred_at, local_date = nxt.local_date, note = nxt.note
   where t.id = p_transfer_id
  returning * into result;
  if result.id is null then
    raise exception 'Transfer not found' using errcode = 'P0002';
  end if;
  return result;
end;
$$;

-- ---------- delete / undo --------------------------------------------------------------
create or replace function public.delete_transfer(p_transfer_id uuid)
returns public.transfers
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result public.transfers;
begin
  update public.transfers t set deleted_at = now()
   where t.id = p_transfer_id and t.deleted_at is null
  returning * into result;
  if result.id is null then
    raise exception 'Transfer not found' using errcode = 'P0002';
  end if;
  return result;
end;
$$;

-- Скасувати мою останню дію з переказом (вікно й конфлікти — як для транзакцій).
create or replace function public.undo_transfer(p_transfer_id uuid)
returns public.transfers
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.audit_log;
  latest bigint;
  prev public.transfers;
  result public.transfers;
begin
  select * into a from public.audit_log l
   where l.entity_type = 'transfers' and l.entity_id = p_transfer_id and l.actor_user_id = (select auth.uid())
   order by l.id desc limit 1;
  if not found or not private.is_household_member(a.household_id) then
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  if a.created_at < now() - private.undo_window() then
    raise exception 'Undo window has passed' using errcode = 'P0002', hint = 'undo_expired';
  end if;
  select max(l.id) into latest from public.audit_log l
   where l.entity_type = 'transfers' and l.entity_id = p_transfer_id;
  if latest <> a.id then
    raise exception 'Transfer was changed after this action' using errcode = '40001', hint = 'undo_conflict';
  end if;

  if a.action in ('insert', 'restore') then
    update public.transfers set deleted_at = now() where id = p_transfer_id returning * into result;
  elsif a.action = 'soft_delete' then
    update public.transfers set deleted_at = null where id = p_transfer_id returning * into result;
  elsif a.action = 'update' then
    prev := jsonb_populate_record(null::public.transfers, a.before);
    update public.transfers t set
      from_account_id = prev.from_account_id, to_account_id = prev.to_account_id,
      from_amount_minor = prev.from_amount_minor, to_amount_minor = prev.to_amount_minor,
      fx_rate = prev.fx_rate, fx_rate_source = prev.fx_rate_source,
      occurred_at = prev.occurred_at, local_date = prev.local_date, note = prev.note, deleted_at = prev.deleted_at
     where t.id = p_transfer_id
    returning * into result;
  else
    raise exception 'Nothing to undo' using errcode = 'P0002';
  end if;
  return result;
end;
$$;

revoke all on function private.rate_from_amounts(bigint, bigint, char, char) from public, anon;
revoke all on function private.price_transfer(public.transfers, boolean, boolean) from public, anon;
grant execute on function private.rate_from_amounts(bigint, bigint, char, char) to authenticated;
grant execute on function private.price_transfer(public.transfers, boolean, boolean) to authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.create_transfer(uuid, uuid, uuid, bigint, bigint, numeric, timestamptz, date, text, public.transaction_source, text, text)',
    'public.update_transfer(uuid, jsonb)',
    'public.delete_transfer(uuid)',
    'public.undo_transfer(uuid)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end;
$$;
