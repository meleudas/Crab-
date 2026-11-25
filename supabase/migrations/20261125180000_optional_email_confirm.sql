-- Режим без поштового провайдера: критичні видалення підтверджуються введенням
-- точної назви (перевіряє сервер). Коли Edge Function бачить RESEND_API_KEY
-- (або MAIL_WEBHOOK_URL) і CONFIRM_EMAIL_FROM, вона виставляє прапорець —
-- і знову потрібен код з листа. Клієнт прапорець змінити не може.

create table if not exists private.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

revoke all on table private.app_config from public, anon, authenticated;

insert into private.app_config (key, value)
  values ('destructive_email_delivery', 'false'::jsonb)
  on conflict (key) do nothing;

create or replace function private.destructive_email_delivery()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select value = 'true'::jsonb from private.app_config where key = 'destructive_email_delivery'),
    false
  );
$$;

create or replace function private.destructive_confirm_phrase(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_name is null or length(trim(p_name)) = 0 then 'видалити'
    else trim(p_name)
  end;
$$;

create or replace function private.set_destructive_email_delivery(p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  insert into private.app_config (key, value, updated_at)
    values ('destructive_email_delivery', to_jsonb(p_enabled), now())
    on conflict (key) do update set value = to_jsonb(p_enabled), updated_at = now();
end;
$$;

create or replace function public.set_destructive_email_delivery(p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  insert into private.app_config (key, value, updated_at)
    values ('destructive_email_delivery', to_jsonb(p_enabled), now())
    on conflict (key) do update set value = to_jsonb(p_enabled), updated_at = now();
end;
$$;

revoke all on function private.set_destructive_email_delivery(boolean) from public, anon, authenticated;
revoke all on function public.set_destructive_email_delivery(boolean) from public, anon, authenticated;
grant execute on function private.set_destructive_email_delivery(boolean) to service_role;
grant execute on function public.set_destructive_email_delivery(boolean) to service_role;

-- Превʼю: requires_email лише коли доставка пошти увімкнена; інакше requires_typed_confirm.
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
  critical boolean := true;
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
  email_on boolean := private.destructive_email_delivery();
  phrase text;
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
    if email_on then
      raise exception 'Account has no email' using errcode = 'P0002', hint = 'confirmation_no_email';
    end if;
    email_masked := '';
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
      critical := true;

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
      critical := tx_n > 0 or tr_n > 0;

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
      target_name := null;
      critical := true;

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
      select p.display_name into member_name
        from public.profiles p
       where p.household_id = hid and p.user_id = targets[1];
      if not found then
        raise exception 'Member not found' using errcode = 'P0002';
      end if;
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
      critical := true;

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
      critical := contrib_n > 0;

    when 'delete_all_receipts' then
      if not private.is_household_owner(hid) then
        raise exception 'Only an owner can delete all receipts' using errcode = '42501';
      end if;
      targets := array[hid];
      select count(*) into receipt_n from public.receipts r
       where r.household_id = hid and r.status is distinct from 'discarded';
      target_name := h.name;
      critical := receipt_n > 0;
  end case;

  phrase := case when critical then private.destructive_confirm_phrase(target_name) else null end;

  return jsonb_build_object(
    'action', p_action,
    'household_id', hid,
    'household_name', h.name,
    'target_ids', to_jsonb(targets),
    'target_name', target_name,
    'email_masked', email_masked,
    'requires_email', critical and email_on,
    'requires_typed_confirm', critical and not email_on,
    'confirm_phrase', phrase,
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

drop function if exists public.execute_destructive_action(text, uuid, uuid[]);

create or replace function public.execute_destructive_action(
  p_action text,
  p_household_id uuid,
  p_targets uuid[] default '{}'::uuid[],
  p_confirm_text text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  preview jsonb;
  targets uuid[];
  expected text;
begin
  preview := private.destructive_preview(p_action, p_household_id, p_targets);
  if coalesce((preview ->> 'requires_email')::boolean, false) then
    raise exception 'This action requires email confirmation'
      using errcode = '42501', hint = 'confirmation_required';
  end if;
  if coalesce((preview ->> 'requires_typed_confirm')::boolean, false) then
    expected := preview ->> 'confirm_phrase';
    if expected is null or btrim(coalesce(p_confirm_text, '')) is distinct from expected then
      raise exception 'Typed confirmation does not match the current name'
        using errcode = '22023', hint = 'confirmation_mismatch';
    end if;
  end if;
  targets := private.sorted_uuids(array(select jsonb_array_elements_text(preview -> 'target_ids')::uuid));
  perform private.grant_confirmation(p_action, (select auth.uid()), targets);
  preview := coalesce(private.perform_destructive_action(p_action, p_household_id, targets), preview);
  perform private.grant_confirmation('', (select auth.uid()), array[]::uuid[]);
  return preview;
end;
$$;

revoke all on function public.execute_destructive_action(text, uuid, uuid[], text) from public, anon;
grant execute on function public.execute_destructive_action(text, uuid, uuid[], text) to authenticated;
