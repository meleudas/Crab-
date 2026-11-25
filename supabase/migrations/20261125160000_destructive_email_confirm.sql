-- =====================================================================================
-- Підтвердження важливих видалень кодом і посиланням з листа користувача.
--
-- Без валідного одноразового токена (привʼязаного до користувача, дії і цілей, 15 хв,
-- не більше 5 спроб) критичні RPC не виконуються. Прямі DELETE/UPDATE обходяться
-- тригерами. Лист надсилає Edge Function `destructive-confirm` (Resend або SMTP).
-- =====================================================================================

-- ---------- Дозволені дії аудиту: запит / використання / невдала спроба підтвердження
alter table public.audit_log drop constraint if exists audit_log_action_check;
alter table public.audit_log add constraint audit_log_action_check
  check (action in (
    'insert', 'update', 'delete', 'soft_delete', 'restore',
    'confirm_request', 'confirm_consume', 'confirm_fail'
  ));

-- ---------- Таблиця викликів підтвердження (коди лише як хеш) --------------------------
create table private.destructive_confirmations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  action text not null check (action in (
    'delete_household',
    'archive_account',
    'delete_transactions_bulk',
    'remove_member',
    'delete_goal',
    'delete_all_receipts'
  )),
  target_ids uuid[] not null,
  code_hash text not null,
  link_hash bytea not null,
  preview jsonb not null default '{}'::jsonb,
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  last_sent_at timestamptz not null default now()
);

create index destructive_confirmations_user_idx
  on private.destructive_confirmations (user_id, created_at desc);
create index destructive_confirmations_lookup_idx
  on private.destructive_confirmations (user_id, action, household_id, used_at);

revoke all on private.destructive_confirmations from public, anon, authenticated;

-- ---------- Константи й дрібні хелпери ------------------------------------------------
create or replace function private.destructive_ttl()
returns interval language sql immutable set search_path = '' as $$
  select interval '15 minutes';
$$;

create or replace function private.destructive_resend_cooldown()
returns interval language sql immutable set search_path = '' as $$
  select interval '60 seconds';
$$;

create or replace function private.mask_email(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_email is null or position('@' in p_email) < 2 then '***'
    else left(p_email, 1) || '***' || substr(p_email, position('@' in p_email))
  end;
$$;

create or replace function private.sorted_uuids(p_ids uuid[])
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select coalesce((select array_agg(u order by u) from unnest(coalesce(p_ids, array[]::uuid[])) as u), array[]::uuid[]);
$$;

create or replace function private.confirmation_granted(p_action text, p_target uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select current_setting('crab.destructive_action', true) = p_action
     and current_setting('crab.destructive_user', true) = coalesce((select auth.uid())::text, current_setting('crab.destructive_user', true))
     and (',' || coalesce(current_setting('crab.destructive_targets', true), '') || ',') like '%,' || p_target::text || ',%';
$$;

create or replace function private.grant_confirmation(p_action text, p_user uuid, p_targets uuid[])
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform set_config('crab.destructive_action', p_action, true);
  perform set_config('crab.destructive_user', p_user::text, true);
  perform set_config('crab.destructive_targets', array_to_string(private.sorted_uuids(p_targets), ','), true);
end;
$$;

create or replace function private.account_has_activity(p_account_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.transactions t
     where t.account_id = p_account_id and t.deleted_at is null
  ) or exists (
    select 1 from public.transfers tr
     where tr.deleted_at is null
       and (tr.from_account_id = p_account_id or tr.to_account_id = p_account_id)
  );
$$;

create or replace function private.write_confirm_audit(
  p_household_id uuid,
  p_action text,
  p_entity uuid,
  p_payload jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ch text;
begin
  ch := nullif(current_setting('app.channel', true), '');
  if ch is null or ch not in ('web', 'telegram', 'assistant', 'system') then
    ch := case when auth.uid() is null then 'system' else 'web' end;
  end if;
  insert into public.audit_log (
    household_id, actor_user_id, channel, action, entity_type, entity_id, before, after
  ) values (
    p_household_id, auth.uid(), ch::public.audit_channel, p_action,
    'destructive_confirmations', p_entity, null, p_payload
  );
end;
$$;

-- ---------- Перевірка прав і збір превʼю ---------------------------------------------
create or replace function private.destructive_preview(
  p_action text,
  p_household_id uuid,
  p_targets uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  targets uuid[] := private.sorted_uuids(p_targets);
  hid uuid := p_household_id;
  h public.households;
  email_masked text;
  requires_email boolean := true;
  target_name text;
  tx_n integer := 0;
  tr_n integer := 0;
  mem_n integer := 0;
  contrib_n integer := 0;
  receipt_n integer := 0;
  last_member boolean := false;
  acc public.accounts;
  goal public.goals;
  member_name text;
  v_count integer;
begin
  if uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if p_action not in (
    'delete_household', 'archive_account', 'delete_transactions_bulk',
    'remove_member', 'delete_goal', 'delete_all_receipts'
  ) then
    raise exception 'Unknown destructive action' using errcode = '22023';
  end if;

  select * into h from public.households where id = hid;
  if not found then
    raise exception 'Household not found' using errcode = 'P0002';
  end if;

  select private.mask_email(u.email) into email_masked
    from auth.users u where u.id = uid;
  if email_masked is null then
    raise exception 'Account has no email' using errcode = 'P0002', hint = 'confirmation_no_email';
  end if;

  case p_action
    when 'delete_household' then
      if not private.is_household_owner(hid) then
        raise exception 'Only an owner can delete the household' using errcode = '42501';
      end if;
      if array_length(targets, 1) is not null and targets <> array[hid] then
        raise exception 'Targets do not match the action' using errcode = '22023', hint = 'confirmation_wrong_target';
      end if;
      targets := array[hid];
      select count(*) into mem_n from public.profiles p where p.household_id = hid;
      select count(*) into tx_n from public.transactions t where t.household_id = hid and t.deleted_at is null;
      select count(*) into tr_n from public.transfers t where t.household_id = hid and t.deleted_at is null;
      select count(*) into receipt_n from public.receipts r where r.household_id = hid and r.status is distinct from 'discarded';
      target_name := h.name;
      requires_email := true;

    when 'archive_account' then
      if not private.is_household_member(hid) then
        raise exception 'Not a member of this household' using errcode = '42501';
      end if;
      if array_length(targets, 1) is distinct from 1 then
        raise exception 'Specify one account' using errcode = '22023';
      end if;
      select * into acc from public.accounts a where a.id = targets[1] and a.household_id = hid;
      if not found then
        raise exception 'Account not found' using errcode = 'P0002';
      end if;
      select count(*) into tx_n from public.transactions t
       where t.account_id = acc.id and t.deleted_at is null;
      select count(*) into tr_n from public.transfers t
       where t.deleted_at is null and (t.from_account_id = acc.id or t.to_account_id = acc.id);
      target_name := acc.name;
      requires_email := tx_n > 0 or tr_n > 0;

    when 'delete_transactions_bulk' then
      if not private.is_household_member(hid) then
        raise exception 'Not a member of this household' using errcode = '42501';
      end if;
      if array_length(targets, 1) is null then
        raise exception 'Specify transactions to delete' using errcode = '22023';
      end if;
      select count(*) into v_count from public.transactions t
       where t.id = any (targets) and t.household_id = hid and t.deleted_at is null;
      if v_count <> array_length(targets, 1) then
        raise exception 'Some transactions were not found or are not visible' using errcode = 'P0002';
      end if;
      tx_n := v_count;
      requires_email := true;

    when 'remove_member' then
      if array_length(targets, 1) is distinct from 1 then
        raise exception 'Specify one member' using errcode = '22023';
      end if;
      if targets[1] = uid then
        if not private.is_household_member(hid) then
          raise exception 'Not a member of this household' using errcode = '42501';
        end if;
      elsif not private.is_household_owner(hid) then
        raise exception 'Only an owner can remove a member' using errcode = '42501';
      end if;
      select p.display_name, p.role into member_name, target_name
        from public.profiles p
       where p.household_id = hid and p.user_id = targets[1];
      if not found then
        raise exception 'Member not found' using errcode = 'P0002';
      end if;
      -- Не можна прибрати останнього owner, поки є інші учасники.
      if exists (
        select 1 from public.profiles p
         where p.household_id = hid and p.user_id = targets[1] and p.role = 'owner'
      ) and not exists (
        select 1 from public.profiles p
         where p.household_id = hid and p.user_id <> targets[1] and p.role = 'owner'
      ) and exists (
        select 1 from public.profiles p
         where p.household_id = hid and p.user_id <> targets[1]
      ) then
        raise exception 'Cannot remove the last owner while other members remain'
          using errcode = '42501', hint = 'last_owner';
      end if;
      last_member := not exists (
        select 1 from public.profiles p where p.household_id = hid and p.user_id <> targets[1]
      );
      target_name := member_name;
      requires_email := true;

    when 'delete_goal' then
      if array_length(targets, 1) is distinct from 1 then
        raise exception 'Specify one goal' using errcode = '22023';
      end if;
      select * into goal from public.goals g where g.id = targets[1] and g.household_id = hid;
      if not found then
        raise exception 'Goal not found' using errcode = 'P0002';
      end if;
      if goal.user_id <> uid and not (goal.is_shared and private.is_household_owner(hid)) then
        raise exception 'Cannot delete this goal' using errcode = '42501';
      end if;
      select count(*) into contrib_n from public.goal_contributions c where c.goal_id = goal.id;
      target_name := goal.name;
      requires_email := contrib_n > 0;

    when 'delete_all_receipts' then
      if not private.is_household_owner(hid) then
        raise exception 'Only an owner can delete all receipts' using errcode = '42501';
      end if;
      targets := array[hid];
      select count(*) into receipt_n from public.receipts r
       where r.household_id = hid and r.status is distinct from 'discarded';
      target_name := h.name;
      requires_email := receipt_n > 0;
  end case;

  return jsonb_build_object(
    'action', p_action,
    'household_id', hid,
    'household_name', h.name,
    'target_ids', to_jsonb(targets),
    'target_name', target_name,
    'email_masked', email_masked,
    'requires_email', requires_email,
    'last_member', last_member,
    'counts', jsonb_build_object(
      'transactions', tx_n,
      'transfers', tr_n,
      'members', mem_n,
      'contributions', contrib_n,
      'receipts', receipt_n
    )
  );
end;
$$;

create or replace function public.preview_destructive_action(
  p_action text,
  p_household_id uuid,
  p_targets uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return private.destructive_preview(p_action, p_household_id, p_targets);
end;
$$;

-- Створює виклик з уже порахованими хешами (лише service_role / тести).
create or replace function private.issue_destructive_confirmation(
  p_user_id uuid,
  p_action text,
  p_household_id uuid,
  p_targets uuid[],
  p_code_hash text,
  p_link_hash bytea,
  p_preview jsonb
)
returns table (
  confirmation_id uuid,
  expires_at timestamptz,
  resend_after timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  targets uuid[] := private.sorted_uuids(
    case
      when p_preview ? 'target_ids' then array(select jsonb_array_elements_text(p_preview -> 'target_ids')::uuid)
      else p_targets
    end
  );
  prev private.destructive_confirmations;
  new_id uuid;
  exp timestamptz := now() + private.destructive_ttl();
  n_hour integer;
begin
  -- ліміт запитів: 10 / годину на користувача
  select count(*) into n_hour from private.destructive_confirmations c
   where c.user_id = p_user_id and c.created_at > now() - interval '1 hour';
  if n_hour >= 10 then
    raise exception 'Too many confirmation requests' using errcode = '55000', hint = 'confirmation_rate';
  end if;

  select * into prev from private.destructive_confirmations c
   where c.user_id = p_user_id and c.action = p_action and c.household_id = p_household_id
     and c.target_ids = targets and c.used_at is null and c.expires_at > now()
   order by c.created_at desc
   limit 1;

  if found and prev.last_sent_at > now() - private.destructive_resend_cooldown() then
    raise exception 'Wait before requesting another code'
      using errcode = '55000', hint = 'confirmation_cooldown';
  end if;

  -- попередні невикористані виклики на ту саму дію більше не дійсні
  update private.destructive_confirmations c
     set used_at = coalesce(c.used_at, now())
   where c.user_id = p_user_id and c.action = p_action and c.household_id = p_household_id
     and c.target_ids = targets and c.used_at is null;

  insert into private.destructive_confirmations (
    user_id, household_id, action, target_ids, code_hash, link_hash, preview, expires_at
  ) values (
    p_user_id, p_household_id, p_action, targets, p_code_hash, p_link_hash, p_preview, exp
  ) returning id into new_id;

  perform private.write_confirm_audit(
    p_household_id, 'confirm_request', new_id,
    jsonb_build_object('action', p_action, 'targets', to_jsonb(targets))
  );

  confirmation_id := new_id;
  expires_at := exp;
  resend_after := now() + private.destructive_resend_cooldown();
  return next;
end;
$$;

-- Виконання дії після перевірки коду або токена з посилання.
create or replace function public.execute_destructive_confirmation(
  p_confirmation_id uuid,
  p_code text default null,
  p_link_token text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  c private.destructive_confirmations;
  preview jsonb;
  code_ok boolean := false;
  link_ok boolean := false;
  result jsonb;
  paths text[];
begin
  if uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if (p_code is null or length(trim(p_code)) = 0) and (p_link_token is null or length(trim(p_link_token)) = 0) then
    raise exception 'Enter the code or open the link from the email'
      using errcode = '22023', hint = 'confirmation_invalid';
  end if;

  select * into c from private.destructive_confirmations where id = p_confirmation_id for update;
  if not found or c.user_id is distinct from uid then
    raise exception 'Confirmation not found' using errcode = 'P0002', hint = 'confirmation_invalid';
  end if;
  if c.used_at is not null then
    return jsonb_build_object('ok', false, 'hint', 'confirmation_used', 'error', 'Confirmation already used');
  end if;
  if c.expires_at <= now() then
    return jsonb_build_object('ok', false, 'hint', 'confirmation_expired', 'error', 'Confirmation has expired');
  end if;
  if c.attempts >= c.max_attempts then
    return jsonb_build_object('ok', false, 'hint', 'confirmation_locked', 'error', 'Too many confirmation attempts', 'locked', true);
  end if;

  if p_code is not null and length(trim(p_code)) > 0 then
    code_ok := extensions.crypt(trim(p_code), c.code_hash) = c.code_hash;
  end if;
  if p_link_token is not null and length(trim(p_link_token)) > 0 then
    link_ok := private.token_hash(trim(p_link_token)) = c.link_hash;
  end if;

  if not code_ok and not link_ok then
    update private.destructive_confirmations
       set attempts = attempts + 1
     where id = c.id;
    perform private.write_confirm_audit(
      c.household_id, 'confirm_fail', c.id,
      jsonb_build_object('attempts', c.attempts + 1, 'action', c.action)
    );
    -- Не RAISE: інакше інкремент спроби відкотиться разом із транзакцією запиту.
    if c.attempts + 1 >= c.max_attempts then
      return jsonb_build_object('ok', false, 'hint', 'confirmation_locked',
        'error', 'Too many confirmation attempts', 'attempts', c.attempts + 1, 'locked', true);
    end if;
    return jsonb_build_object('ok', false, 'hint', 'confirmation_invalid',
      'error', 'Invalid confirmation code', 'attempts', c.attempts + 1, 'locked', false);
  end if;

  -- права могли змінитися після запиту листа
  preview := private.destructive_preview(c.action, c.household_id, c.target_ids);
  if private.sorted_uuids(c.target_ids)
       <> private.sorted_uuids(array(select jsonb_array_elements_text(coalesce(preview -> 'target_ids', '[]'::jsonb))::uuid)) then
    raise exception 'Targets do not match the action' using errcode = '22023', hint = 'confirmation_wrong_target';
  end if;

  update private.destructive_confirmations set used_at = now(), attempts = attempts + 1 where id = c.id;
  perform private.grant_confirmation(c.action, uid, c.target_ids);
  perform private.write_confirm_audit(
    c.household_id, 'confirm_consume', c.id,
    jsonb_build_object('action', c.action, 'targets', to_jsonb(c.target_ids))
  );

  result := private.perform_destructive_action(c.action, c.household_id, c.target_ids);
  perform private.grant_confirmation('', uid, array[]::uuid[]);
  return coalesce(result, preview);
end;
$$;

-- Виконати дію, яка не потребує листа (порожній рахунок / ціль без внесків).
create or replace function public.execute_destructive_action(
  p_action text,
  p_household_id uuid,
  p_targets uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  preview jsonb;
  targets uuid[];
begin
  preview := private.destructive_preview(p_action, p_household_id, p_targets);
  if coalesce((preview ->> 'requires_email')::boolean, true) then
    raise exception 'This action requires email confirmation'
      using errcode = '42501', hint = 'confirmation_required';
  end if;
  targets := private.sorted_uuids(array(select jsonb_array_elements_text(preview -> 'target_ids')::uuid));
  perform private.grant_confirmation(p_action, (select auth.uid()), targets);
  preview := coalesce(private.perform_destructive_action(p_action, p_household_id, targets), preview);
  perform private.grant_confirmation('', (select auth.uid()), array[]::uuid[]);
  return preview;
end;
$$;

-- Фактичне виконання (викликається лише після grant_confirmation або коли лист не потрібен).
create or replace function private.perform_destructive_action(
  p_action text,
  p_household_id uuid,
  p_targets uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  paths text[];
  n integer := 0;
  other_members integer;
begin
  case p_action
    when 'delete_household' then
      if not private.is_household_owner(p_household_id) then
        raise exception 'Only an owner can delete the household' using errcode = '42501';
      end if;
      update public.households set deleted_at = now() where id = p_household_id and deleted_at is null;
      update public.user_preferences set current_household_id = null
       where current_household_id = p_household_id;
      return jsonb_build_object('ok', true, 'action', p_action);

    when 'archive_account' then
      update public.accounts set deleted_at = now(), is_active = false
       where id = p_targets[1] and household_id = p_household_id and deleted_at is null;
      get diagnostics n = row_count;
      if n = 0 then
        raise exception 'Account not found' using errcode = 'P0002';
      end if;
      return jsonb_build_object('ok', true, 'action', p_action);

    when 'delete_transactions_bulk' then
      update public.transactions t set deleted_at = now()
       where t.id = any (p_targets) and t.household_id = p_household_id and t.deleted_at is null;
      get diagnostics n = row_count;
      if n <> array_length(p_targets, 1) then
        raise exception 'Some transactions were not found or are not visible' using errcode = 'P0002';
      end if;
      return jsonb_build_object('ok', true, 'action', p_action, 'deleted', n);

    when 'remove_member' then
      select count(*) into other_members from public.profiles p
       where p.household_id = p_household_id and p.user_id <> p_targets[1];
      if other_members = 0 then
        -- останній учасник: soft-delete household, профіль лишаємо для відновлення
        update public.households set deleted_at = coalesce(deleted_at, now())
         where id = p_household_id;
        update public.user_preferences set current_household_id = null
         where current_household_id = p_household_id;
        return jsonb_build_object('ok', true, 'action', p_action, 'household_deleted', true);
      end if;
      delete from public.profiles
       where household_id = p_household_id and user_id = p_targets[1];
      get diagnostics n = row_count;
      if n = 0 then
        raise exception 'Member not found' using errcode = 'P0002';
      end if;
      if p_targets[1] = uid then
        update public.user_preferences set current_household_id = null
         where user_id = uid and current_household_id = p_household_id;
      end if;
      return jsonb_build_object('ok', true, 'action', p_action, 'household_deleted', false);

    when 'delete_goal' then
      delete from public.goals where id = p_targets[1] and household_id = p_household_id;
      get diagnostics n = row_count;
      if n = 0 then
        raise exception 'Goal not found' using errcode = 'P0002';
      end if;
      return jsonb_build_object('ok', true, 'action', p_action);

    when 'delete_all_receipts' then
      -- soft-delete транзакцій збережених чеків і позначити чеки discarded; шляхи фото — клієнту
      update public.transactions t set deleted_at = now()
       where t.household_id = p_household_id and t.deleted_at is null
         and t.receipt_id in (
           select r.id from public.receipts r
            where r.household_id = p_household_id and r.status is distinct from 'discarded'
         );
      select coalesce(array_agg(r.storage_path) filter (where r.storage_path is not null), array[]::text[])
        into paths
        from public.receipts r
       where r.household_id = p_household_id and r.status is distinct from 'discarded';
      update public.receipts set status = 'discarded'
       where household_id = p_household_id and status is distinct from 'discarded';
      get diagnostics n = row_count;
      return jsonb_build_object('ok', true, 'action', p_action, 'deleted', n, 'storage_paths', to_jsonb(paths));
  end case;
end;
$$;

-- ---------- Тригери: без токена критичні шляхи закриті --------------------------------
create or replace function private.tg_accounts_require_confirm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- системні/сервісні оновлення (auth.uid() порожній) не блокуємо
  if (select auth.uid()) is null then
    return new;
  end if;
  if new.deleted_at is not null and old.deleted_at is null
     and private.account_has_activity(new.id)
     and not private.confirmation_granted('archive_account', new.id) then
    raise exception 'Archiving an account with transactions requires email confirmation'
      using errcode = '42501', hint = 'confirmation_required';
  end if;
  return new;
end;
$$;

create trigger accounts_require_confirm
  before update of deleted_at on public.accounts
  for each row execute function private.tg_accounts_require_confirm();

create or replace function private.tg_goals_require_confirm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return old;
  end if;
  if exists (select 1 from public.goal_contributions c where c.goal_id = old.id)
     and not private.confirmation_granted('delete_goal', old.id) then
    raise exception 'Deleting a goal with contributions requires email confirmation'
      using errcode = '42501', hint = 'confirmation_required';
  end if;
  return old;
end;
$$;

create trigger goals_require_confirm
  before delete on public.goals
  for each row execute function private.tg_goals_require_confirm();

create or replace function private.tg_profiles_require_confirm()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- каскад з auth.users / purge: auth.uid() порожній
  if (select auth.uid()) is null then
    return old;
  end if;
  if not private.confirmation_granted('remove_member', old.user_id) then
    raise exception 'Removing a member requires email confirmation'
      using errcode = '42501', hint = 'confirmation_required';
  end if;
  return old;
end;
$$;

create trigger profiles_require_confirm
  before delete on public.profiles
  for each row execute function private.tg_profiles_require_confirm();

-- delete_household тепер вимагає підтвердження (стара сигнатура більше не існує як відкритий шлях).
create or replace function public.delete_household(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Deleting a household requires email confirmation'
    using errcode = '42501', hint = 'confirmation_required';
end;
$$;


-- Превʼю вже створеного виклику (сторінка з посилання в листі).
create or replace function public.get_destructive_challenge(p_confirmation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c private.destructive_confirmations;
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into c from private.destructive_confirmations where id = p_confirmation_id;
  if not found or c.user_id is distinct from uid then
    raise exception 'Confirmation not found' using errcode = 'P0002', hint = 'confirmation_invalid';
  end if;
  if c.used_at is not null then
    raise exception 'Confirmation already used' using errcode = '55000', hint = 'confirmation_used';
  end if;
  if c.expires_at <= now() then
    raise exception 'Confirmation has expired' using errcode = '22023', hint = 'confirmation_expired';
  end if;
  return jsonb_build_object(
    'id', c.id,
    'expires_at', c.expires_at,
    'preview', c.preview
  );
end;
$$;

revoke all on function public.get_destructive_challenge(uuid) from public, anon;
grant execute on function public.get_destructive_challenge(uuid) to authenticated;

-- ---------- Гранти -------------------------------------------------------------------
revoke all on function public.preview_destructive_action(text, uuid, uuid[]) from public, anon;
revoke all on function public.execute_destructive_confirmation(uuid, text, text) from public, anon;
revoke all on function public.execute_destructive_action(text, uuid, uuid[]) from public, anon;
revoke all on function public.delete_household(uuid) from public, anon;
grant execute on function public.preview_destructive_action(text, uuid, uuid[]) to authenticated;
grant execute on function public.execute_destructive_confirmation(uuid, text, text) to authenticated;
grant execute on function public.execute_destructive_action(text, uuid, uuid[]) to authenticated;
grant execute on function public.delete_household(uuid) to authenticated;


create or replace function private.issue_destructive_confirmation_plain(
  p_user_id uuid,
  p_action text,
  p_household_id uuid,
  p_targets uuid[],
  p_code text,
  p_link text,
  p_preview jsonb
)
returns table (
  confirmation_id uuid,
  expires_at timestamptz,
  resend_after timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_code is null or p_code !~ '^[0-9]{6}$' then
    raise exception 'Code must be 6 digits' using errcode = '22023';
  end if;
  if p_link is null or length(p_link) < 16 then
    raise exception 'Link token is too short' using errcode = '22023';
  end if;
  return query
    select * from private.issue_destructive_confirmation(
      p_user_id, p_action, p_household_id, p_targets,
      extensions.crypt(p_code, extensions.gen_salt('bf', 6)),
      private.token_hash(p_link),
      p_preview
    );
end;
$$;

revoke all on function private.issue_destructive_confirmation_plain(uuid, text, uuid, uuid[], text, text, jsonb) from public, anon, authenticated;
grant execute on function private.issue_destructive_confirmation_plain(uuid, text, uuid, uuid[], text, text, jsonb) to service_role;

create or replace function public.issue_destructive_confirmation_plain(
  p_user_id uuid,
  p_action text,
  p_household_id uuid,
  p_targets uuid[],
  p_code text,
  p_link text,
  p_preview jsonb
)
returns table (
  confirmation_id uuid,
  expires_at timestamptz,
  resend_after timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Only the mailer may issue confirmation codes' using errcode = '42501';
  end if;
  return query
    select * from private.issue_destructive_confirmation_plain(
      p_user_id, p_action, p_household_id, p_targets, p_code, p_link, p_preview
    );
end;
$$;

revoke all on function public.issue_destructive_confirmation_plain(uuid, text, uuid, uuid[], text, text, jsonb) from public, anon, authenticated;
grant execute on function public.issue_destructive_confirmation_plain(uuid, text, uuid, uuid[], text, text, jsonb) to service_role;


revoke all on function private.issue_destructive_confirmation(uuid, text, uuid, uuid[], text, bytea, jsonb) from public, anon, authenticated;
grant execute on function private.issue_destructive_confirmation(uuid, text, uuid, uuid[], text, bytea, jsonb) to service_role;
grant execute on function private.destructive_preview(text, uuid, uuid[]) to service_role;
grant execute on function private.mask_email(text) to service_role;

-- Останній учасник більше не може вийти без підтвердження: існуючий тригер
-- soft-delete'ив household і повертав NULL, тож profiles_require_confirm не викликався.
create or replace function private.tg_profiles_last_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.profiles p
     where p.household_id = old.household_id and p.id <> old.id
  ) then
    return old;
  end if;
  if not exists (select 1 from public.households h where h.id = old.household_id) then
    return old;
  end if;
  if current_setting('role', true) = 'authenticated' then
    if not private.confirmation_granted('remove_member', old.user_id)
       and not private.confirmation_granted('delete_household', old.household_id) then
      raise exception 'Leaving a household requires email confirmation'
        using errcode = '42501', hint = 'confirmation_required';
    end if;
    update public.households set deleted_at = coalesce(deleted_at, now()) where id = old.household_id;
    return null;
  end if;
  update public.households set deleted_at = coalesce(deleted_at, now()) where id = old.household_id;
  return old;
end;
$$;
