-- Фаза 7: цілі накопичень, регулярні платежі, «заплановано» в бюджетах, зміни цін підписок,
-- щотижневий дайджест.
--
-- * Цілі — у базовій валюті household. Прогрес = сума явних «внесків» (goal_contributions):
--   внесок — окрема дія, переказ на рахунок цілі його НЕ створює (рішення фази 7, п. 1).
--   Прогноз (середні заощадження за 3 повні місяці, п. 2) рахує ядро з period_summary.
-- * Регулярний платіж має розклад anchor_date + frequency × interval_count; next_seq — номер
--   наступної дати, next_due підтримує тригер. Cron щогодини створює «випадки» (occurrences) на
--   дату платежу і ставить задачу нагадування в Telegram («Записати» / «Пропустити», п. 3).
-- * «Заплановано» (п. 6): незакриті випадки + майбутні дати до кінця періоду
--   (recurring_commitments). Записаний або пропущений випадок перестає резервувати бюджет;
--   записана транзакція далі рахується як витрачене.
-- * Зміни ціни підписок (п. 4) знаходить ядро за транзакціями (merchant + періодичність);
--   тут — лише черга price_check і дедуплікація push (price_alerts).
-- * Дайджест (п. 5): неділя, ≥ 19:00 за часом household, лише цифри, без AI.

alter type public.transaction_source add value if not exists 'recurring';

alter table public.bot_drafts drop constraint bot_drafts_kind_check;
alter table public.bot_drafts add constraint bot_drafts_kind_check
  check (kind in ('transaction', 'transfer', 'receipt', 'goal'));

-- ---------- Допоміжне ---------------------------------------------------------------------------
create or replace function private.household_today(p_household_id uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone h.time_zone)::date from public.households h where h.id = p_household_id;
$$;

-- k-та дата розкладу від anchor (k ≥ 0). Місяці/роки — від anchor, тож 31-ше → 28/29 лютого → 31 березня.
create or replace function private.recurring_date(p_anchor date, p_frequency text, p_interval smallint, p_k integer)
returns date
language sql
immutable
set search_path = ''
as $$
  select case p_frequency
    when 'weekly' then p_anchor + 7 * p_interval * p_k
    when 'monthly' then (p_anchor + make_interval(months => p_interval * p_k))::date
    else (p_anchor + make_interval(years => p_interval * p_k))::date
  end;
$$;

-- ---------- Налаштування сповіщень --------------------------------------------------------------
alter table public.profiles add column notify_recurring_telegram boolean not null default true;
alter table public.profiles add column notify_digest_telegram boolean not null default true;
grant update (notify_recurring_telegram, notify_digest_telegram) on public.profiles to authenticated;

drop function public.my_member_settings(uuid);
create function public.my_member_settings(p_household_id uuid)
returns table (
  role public.household_role,
  display_name text,
  default_account_id uuid,
  notify_budget_telegram boolean,
  notify_recurring_telegram boolean,
  notify_digest_telegram boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select p.role, p.display_name, p.default_account_id, p.notify_budget_telegram,
         p.notify_recurring_telegram, p.notify_digest_telegram
    from public.profiles p
   where p.household_id = p_household_id and p.user_id = (select auth.uid());
$$;

-- null — не змінювати.
create or replace function public.set_notification_prefs(
  p_household_id uuid,
  p_budget boolean default null,
  p_recurring boolean default null,
  p_digest boolean default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.profiles p
     set notify_budget_telegram = coalesce(p_budget, p.notify_budget_telegram),
         notify_recurring_telegram = coalesce(p_recurring, p.notify_recurring_telegram),
         notify_digest_telegram = coalesce(p_digest, p.notify_digest_telegram)
   where p.household_id = p_household_id and p.user_id = (select auth.uid());
  if not found then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
end;
$$;

-- ---------- Цілі --------------------------------------------------------------------------------
create table public.goals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- у базовій валюті household
  target_minor bigint not null check (target_minor > 0),
  deadline date,
  account_id uuid,
  -- 1 — найвищий: заощадження спершу йдуть на неї (прогноз)
  priority smallint not null default 3 check (priority between 1 and 5),
  is_shared boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade,
  foreign key (household_id, account_id) references public.accounts (household_id, id)
);
create index goals_household_idx on public.goals (household_id, priority);
create trigger goals_updated_at before update on public.goals
  for each row execute function private.tg_set_updated_at();

create or replace function private.tg_goals_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.name := btrim(new.name);
  return new;
end;
$$;
create trigger goals_validate before insert or update on public.goals
  for each row execute function private.tg_goals_validate();

create table public.goal_contributions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  goal_id uuid not null,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- відʼємний — зняття з цілі
  amount_minor bigint not null check (amount_minor <> 0 and abs(amount_minor) <= 100000000000),
  local_date date not null,
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  foreign key (household_id, goal_id) references public.goals (household_id, id) on delete cascade
);
create index goal_contributions_goal_idx on public.goal_contributions (goal_id, local_date);

alter table public.goals enable row level security;
alter table public.goal_contributions enable row level security;
revoke all on public.goals, public.goal_contributions from anon, authenticated;
grant select on public.goals, public.goal_contributions to authenticated;
grant insert (id, household_id, name, target_minor, deadline, account_id, priority, is_shared) on public.goals to authenticated;
grant update (name, target_minor, deadline, account_id, priority, is_shared, archived_at) on public.goals to authenticated;
grant delete on public.goals to authenticated;
grant insert (id, household_id, goal_id, amount_minor, local_date, note) on public.goal_contributions to authenticated;
grant delete on public.goal_contributions to authenticated;
grant all on public.goals, public.goal_contributions to service_role;

-- як transactions: owner бачить усе, member — спільні та свої
create policy goals_select on public.goals for select to authenticated
  using (private.is_household_member(household_id)
         and (is_shared or user_id = (select auth.uid()) or private.is_household_owner(household_id)));
create policy goals_insert on public.goals for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
-- змінює автор; спільну ціль — ще й owner
create policy goals_update on public.goals for update to authenticated
  using (private.is_household_member(household_id)
         and (user_id = (select auth.uid()) or (is_shared and private.is_household_owner(household_id))))
  with check (user_id = (select auth.uid()) or (is_shared and private.is_household_owner(household_id)));
create policy goals_delete on public.goals for delete to authenticated
  using (private.is_household_member(household_id)
         and (user_id = (select auth.uid()) or (is_shared and private.is_household_owner(household_id))));

-- внесок бачить той, хто бачить ціль; вносити — у спільну ціль будь-хто з household, в особисту — автор
create policy goal_contributions_select on public.goal_contributions for select to authenticated
  using (exists (select 1 from public.goals g where g.id = goal_id));
create policy goal_contributions_insert on public.goal_contributions for insert to authenticated
  with check (user_id = (select auth.uid())
              and exists (select 1 from public.goals g
                           where g.id = goal_id and g.household_id = goal_contributions.household_id
                             and g.archived_at is null
                             and (g.is_shared or g.user_id = (select auth.uid()))));
create policy goal_contributions_delete on public.goal_contributions for delete to authenticated
  using (user_id = (select auth.uid()) and private.is_household_member(household_id));

-- Цілі household з накопиченим (видимі мені, RLS).
create or replace function public.list_goals(p_household_id uuid)
returns table (
  id uuid,
  user_id uuid,
  name text,
  target_minor bigint,
  deadline date,
  account_id uuid,
  priority smallint,
  is_shared boolean,
  archived_at timestamptz,
  created_at timestamptz,
  saved_minor bigint,
  contributions integer,
  last_contribution_on date
)
language sql
stable
security invoker
set search_path = ''
as $$
  select g.id, g.user_id, g.name, g.target_minor, g.deadline, g.account_id, g.priority, g.is_shared,
         g.archived_at, g.created_at,
         coalesce(sum(c.amount_minor), 0)::bigint, count(c.id)::integer, max(c.local_date)
    from public.goals g
    left join public.goal_contributions c on c.goal_id = g.id
   where g.household_id = p_household_id
   group by g.id
   order by g.archived_at nulls first, g.priority, g.deadline nulls last, g.created_at;
$$;

-- ---------- Регулярні платежі -------------------------------------------------------------------
create table public.recurring_payments (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  type public.transaction_type not null default 'expense',
  -- у валюті рахунку
  amount_minor bigint not null check (amount_minor > 0 and amount_minor <= 100000000000),
  currency char(3) not null default 'UAH',
  account_id uuid not null,
  category_id uuid,
  -- як у транзакціях; за ним вручну записана оплата закриває нагадування
  merchant text check (char_length(merchant) <= 80),
  frequency text not null default 'monthly' check (frequency in ('weekly', 'monthly', 'yearly')),
  interval_count smallint not null default 1 check (interval_count between 1 and 12),
  anchor_date date not null,
  next_seq integer not null default 0 check (next_seq >= 0),
  next_due date not null default '2000-01-01',
  remind boolean not null default true,
  is_shared boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id),
  foreign key (household_id, user_id) references public.profiles (household_id, user_id) on delete cascade,
  foreign key (household_id, account_id) references public.accounts (household_id, id),
  foreign key (household_id, category_id) references public.categories (household_id, id)
);
create index recurring_payments_due_idx on public.recurring_payments (next_due) where active;
create index recurring_payments_household_idx on public.recurring_payments (household_id);
create trigger recurring_payments_updated_at before update on public.recurring_payments
  for each row execute function private.tg_set_updated_at();

-- Валюта = валюта рахунку; категорія — того ж типу; розклад → next_due. Минула anchor_date
-- не створює «боргу» нагадувань: перша дата — сьогодні або пізніше.
create or replace function private.tg_recurring_payments_validate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := private.household_today(new.household_id);
  n integer := 0;
begin
  select a.currency into new.currency from public.accounts a
   where a.id = new.account_id and a.household_id = new.household_id;
  if new.category_id is not null and not exists (
    select 1 from public.categories c
     where c.id = new.category_id and c.deleted_at is null and c.kind::text = new.type::text
  ) then
    raise exception 'Category must be an active % category', new.type using errcode = '22023', hint = 'category_kind';
  end if;
  new.name := btrim(new.name);
  new.merchant := nullif(btrim(new.merchant), '');
  if tg_op = 'INSERT'
     or new.anchor_date is distinct from old.anchor_date
     or new.frequency is distinct from old.frequency
     or new.interval_count is distinct from old.interval_count then
    new.next_seq := 0;
    while private.recurring_date(new.anchor_date, new.frequency, new.interval_count, new.next_seq) < v_today
          and n < 2000 loop
      new.next_seq := new.next_seq + 1;
      n := n + 1;
    end loop;
  end if;
  new.next_due := private.recurring_date(new.anchor_date, new.frequency, new.interval_count, new.next_seq);
  return new;
end;
$$;
create trigger recurring_payments_validate before insert or update on public.recurring_payments
  for each row execute function private.tg_recurring_payments_validate();

create table public.recurring_occurrences (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null,
  payment_id uuid not null,
  seq integer not null,
  due_date date not null,
  -- очікувана сума (у валюті платежу); фактична — у транзакції
  amount_minor bigint not null check (amount_minor > 0),
  currency char(3) not null,
  status text not null default 'pending' check (status in ('pending', 'recorded', 'skipped')),
  transaction_id uuid,
  resolved_by uuid references auth.users (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (payment_id, due_date),
  check ((status = 'pending') = (resolved_at is null)),
  foreign key (household_id, payment_id) references public.recurring_payments (household_id, id) on delete cascade,
  foreign key (household_id, transaction_id) references public.transactions (household_id, id)
    on delete set null (transaction_id)
);
create index recurring_occurrences_pending_idx on public.recurring_occurrences (household_id, due_date)
  where status = 'pending';

alter table public.recurring_payments enable row level security;
alter table public.recurring_occurrences enable row level security;
revoke all on public.recurring_payments, public.recurring_occurrences from anon, authenticated;
grant select on public.recurring_payments, public.recurring_occurrences to authenticated;
grant insert (id, household_id, name, type, amount_minor, account_id, category_id, merchant, frequency,
              interval_count, anchor_date, remind, is_shared, active) on public.recurring_payments to authenticated;
grant update (name, type, amount_minor, account_id, category_id, merchant, frequency, interval_count,
              anchor_date, remind, is_shared, active) on public.recurring_payments to authenticated;
grant delete on public.recurring_payments to authenticated;
grant update (status, transaction_id, resolved_by, resolved_at) on public.recurring_occurrences to authenticated;
grant all on public.recurring_payments, public.recurring_occurrences to service_role;

create policy recurring_payments_select on public.recurring_payments for select to authenticated
  using (private.is_household_member(household_id)
         and (is_shared or user_id = (select auth.uid()) or private.is_household_owner(household_id)));
create policy recurring_payments_insert on public.recurring_payments for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id));
create policy recurring_payments_update on public.recurring_payments for update to authenticated
  using (private.is_household_member(household_id)
         and (user_id = (select auth.uid()) or (is_shared and private.is_household_owner(household_id))))
  with check (user_id = (select auth.uid()) or (is_shared and private.is_household_owner(household_id)));
create policy recurring_payments_delete on public.recurring_payments for delete to authenticated
  using (private.is_household_member(household_id)
         and (user_id = (select auth.uid()) or (is_shared and private.is_household_owner(household_id))));

create policy recurring_occurrences_select on public.recurring_occurrences for select to authenticated
  using (exists (select 1 from public.recurring_payments p where p.id = payment_id));
-- закрити випадок («Записати» / «Пропустити») може той, хто бачить спільний платіж, або автор
create policy recurring_occurrences_update on public.recurring_occurrences for update to authenticated
  using (exists (select 1 from public.recurring_payments p where p.id = payment_id
                   and (p.is_shared or p.user_id = (select auth.uid()))))
  with check (resolved_by = (select auth.uid()));

-- «Записати»: транзакція з очікуваною (або виправленою) сумою на дату платежу. Повторне
-- натискання повертає ту саму транзакцію (ідемпотентність).
create or replace function public.record_recurring_occurrence(
  p_occurrence_id uuid,
  p_amount_minor bigint default null,
  p_local_date date default null,
  p_account_id uuid default null
)
returns public.transactions
language plpgsql
security invoker
set search_path = ''
as $$
declare
  o public.recurring_occurrences;
  p public.recurring_payments;
  result public.transactions;
begin
  select * into o from public.recurring_occurrences x where x.id = p_occurrence_id for update;
  if not found then
    raise exception 'Occurrence not found' using errcode = 'P0002';
  end if;
  select * into p from public.recurring_payments x where x.id = o.payment_id;
  if o.status = 'recorded' and o.transaction_id is not null then
    select * into result from public.transactions t where t.id = o.transaction_id;
    if found then
      return result;
    end if;
  end if;
  if o.status <> 'pending' then
    raise exception 'Occurrence is already resolved' using errcode = '55000', hint = 'occurrence_resolved';
  end if;
  if not (p.is_shared or p.user_id = (select auth.uid())) then
    raise exception 'Only the author can record a personal payment' using errcode = '42501';
  end if;
  result := public.create_transaction(
    p_household_id => o.household_id,
    p_account_id => coalesce(p_account_id, p.account_id),
    p_type => p.type,
    p_amount_minor => coalesce(p_amount_minor, o.amount_minor),
    p_local_date => coalesce(p_local_date, o.due_date),
    p_category_id => p.category_id,
    p_merchant => coalesce(p.merchant, p.name),
    p_note => p.name,
    p_is_shared => p.is_shared,
    p_source => 'recurring',
    p_idempotency_key => 'recurring:' || o.id
  );
  update public.recurring_occurrences
     set status = 'recorded', transaction_id = result.id, resolved_by = (select auth.uid()), resolved_at = now()
   where id = o.id;
  return result;
end;
$$;

create or replace function public.skip_recurring_occurrence(p_occurrence_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  o public.recurring_occurrences;
begin
  select * into o from public.recurring_occurrences x where x.id = p_occurrence_id for update;
  if not found then
    raise exception 'Occurrence not found' using errcode = 'P0002';
  end if;
  if o.status = 'skipped' then
    return;
  end if;
  if o.status <> 'pending' then
    raise exception 'Occurrence is already resolved' using errcode = '55000', hint = 'occurrence_resolved';
  end if;
  update public.recurring_occurrences
     set status = 'skipped', resolved_by = (select auth.uid()), resolved_at = now()
   where id = o.id;
  if not found then
    raise exception 'Only the author can skip a personal payment' using errcode = '42501';
  end if;
end;
$$;

-- Оплату записали вручну (той самий merchant, ±7 днів від дати) → нагадування закрито, резерв
-- бюджету знято. Якщо дата ще не настала — випадок створюється одразу записаним, розклад іде далі.
create or replace function private.tg_transactions_match_recurring()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.recurring_payments;
  v_occ uuid;
begin
  if new.source = 'recurring' or new.deleted_at is not null or new.merchant is null then
    return null;
  end if;
  for p in
    select * from public.recurring_payments x
     where x.household_id = new.household_id and x.active and x.type = new.type
       and x.merchant is not null and lower(x.merchant) = lower(btrim(new.merchant))
       and (x.is_shared or x.user_id = new.user_id)
     order by x.created_at
  loop
    select o.id into v_occ from public.recurring_occurrences o
     where o.payment_id = p.id and o.status = 'pending' and abs(o.due_date - new.local_date) <= 7
     order by abs(o.due_date - new.local_date) limit 1;
    if v_occ is not null then
      update public.recurring_occurrences
         set status = 'recorded', transaction_id = new.id, resolved_by = new.user_id, resolved_at = now()
       where id = v_occ;
      return null;
    end if;
    if abs(p.next_due - new.local_date) <= 7 then
      insert into public.recurring_occurrences
        (household_id, payment_id, seq, due_date, amount_minor, currency, status, transaction_id, resolved_by, resolved_at)
      values (p.household_id, p.id, p.next_seq, p.next_due, p.amount_minor, p.currency, 'recorded', new.id, new.user_id, now())
      on conflict (payment_id, due_date) do nothing;
      update public.recurring_payments set next_seq = next_seq + 1 where id = p.id;
      return null;
    end if;
  end loop;
  return null;
end;
$$;
create trigger transactions_match_recurring after insert on public.transactions
  for each row execute function private.tg_transactions_match_recurring();

-- Резерв бюджету: незакриті випадки + ще не настали дати в [p_from, p_to). Лише активні платежі,
-- видимі мені (RLS). base_amount_minor — за останнім відомим курсом; null — курсу немає.
create or replace function public.recurring_commitments(p_household_id uuid, p_from date, p_to date)
returns table (
  payment_id uuid,
  occurrence_id uuid,
  due_date date,
  type public.transaction_type,
  category_id uuid,
  amount_minor bigint,
  currency char(3),
  base_amount_minor bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with h as (
    select x.base_currency from public.households x where x.id = p_household_id
  ),
  p as (
    select * from public.recurring_payments r where r.household_id = p_household_id and r.active
  ),
  items as (
    select o.payment_id, o.id as occurrence_id, o.due_date, o.amount_minor, o.currency
      from public.recurring_occurrences o
      join p on p.id = o.payment_id
     where o.status = 'pending' and o.due_date >= p_from and o.due_date < p_to
    union all
    select p.id, null::uuid, d.due, p.amount_minor, p.currency
      from p
      cross join lateral (
        select private.recurring_date(p.anchor_date, p.frequency, p.interval_count, s) as due
          from generate_series(p.next_seq, p.next_seq + 60) s
      ) d
     where d.due >= p_from and d.due < p_to
       and not exists (select 1 from public.recurring_occurrences o where o.payment_id = p.id and o.due_date = d.due)
  )
  select i.payment_id, i.occurrence_id, i.due_date, p.type, p.category_id, i.amount_minor, i.currency,
         case when i.currency = h.base_currency then i.amount_minor
              else (select round(i.amount_minor * r.rate)::bigint
                      from private.valuation_rate(p_household_id, i.currency, h.base_currency, least(i.due_date, current_date)) r
                     limit 1)
         end
    from items i
    join p on p.id = i.payment_id
    cross join h
   order by i.due_date, p.name;
$$;

-- Cron: настала дата → випадок (pending) і задача нагадування. Пропущені години/дні (простій
-- cron) доганяються, але нагадування — лише про останній випадок і не старіший за 3 дні.
create or replace function private.schedule_recurring(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
  v_today date;
  v_seq integer;
  v_due date;
  v_occ uuid;
  v_last uuid;
  v_last_due date;
  v_count integer := 0;
  n integer;
begin
  for p in
    select r.*, h.time_zone from public.recurring_payments r
      join public.households h on h.id = r.household_id
     where r.active and h.deleted_at is null and r.next_due <= (p_now at time zone h.time_zone)::date
     for update of r skip locked
  loop
    v_today := (p_now at time zone p.time_zone)::date;
    v_seq := p.next_seq;
    v_due := p.next_due;
    v_last := null;
    n := 0;
    while v_due <= v_today and n < 60 loop
      v_occ := null;
      insert into public.recurring_occurrences (household_id, payment_id, seq, due_date, amount_minor, currency)
      values (p.household_id, p.id, v_seq, v_due, p.amount_minor, p.currency)
      on conflict (payment_id, due_date) do nothing
      returning id into v_occ;
      if v_occ is not null then
        v_last := v_occ;
        v_last_due := v_due;
        v_count := v_count + 1;
      end if;
      v_seq := v_seq + 1;
      v_due := private.recurring_date(p.anchor_date, p.frequency, p.interval_count, v_seq);
      n := n + 1;
    end loop;
    update public.recurring_payments set next_seq = v_seq where id = p.id;
    if p.remind and v_last is not null and v_last_due >= v_today - 3 then
      insert into private.jobs (kind, household_id, payload, dedupe_key)
      values ('recurring_due', p.household_id, jsonb_build_object('occurrence_id', v_last, 'local_date', v_last_due),
              'recurring_due:' || v_last)
      on conflict (dedupe_key) where status = 'pending' do nothing;
    end if;
  end loop;
  return v_count;
end;
$$;

-- ---------- Черга: нові типи задач --------------------------------------------------------------
alter table private.jobs drop constraint jobs_kind_check;
alter table private.jobs add constraint jobs_kind_check
  check (kind in ('budget_check', 'recurring_due', 'price_check', 'weekly_digest'));

-- Нова витрата з merchant → перевірити зміни цін підписок (раз на household і день).
create or replace function private.tg_enqueue_price_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type <> 'expense' or new.deleted_at is not null or new.merchant is null then
    return null;
  end if;
  insert into private.jobs (kind, household_id, payload, dedupe_key)
  values ('price_check', new.household_id, jsonb_build_object('local_date', new.local_date),
          'price_check:' || new.household_id || ':' || new.local_date)
  on conflict (dedupe_key) where status = 'pending' do nothing;
  return null;
end;
$$;
create trigger transactions_price_check after insert on public.transactions
  for each row execute function private.tg_enqueue_price_check();

-- Неділя, 19:00–23:59 за часом household → задача дайджесту за тиждень (пн–нд). Раз на тиждень:
-- ключ перевіряється серед усіх задач, не лише незабраних.
create or replace function private.enqueue_weekly_digests(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  insert into private.jobs (kind, household_id, payload, dedupe_key)
  select 'weekly_digest', h.id, jsonb_build_object('week_start', w.ws, 'local_date', w.ld),
         'weekly_digest:' || h.id || ':' || w.ws
    from public.households h
    cross join lateral (select (p_now at time zone h.time_zone) as lt) l
    cross join lateral (select l.lt::date as ld, l.lt::date - (extract(isodow from l.lt)::integer - 1) as ws) w
   where h.deleted_at is null
     and extract(isodow from l.lt) = 7 and extract(hour from l.lt) >= 19
     and exists (select 1 from public.profiles p
                   join public.telegram_links t on t.user_id = p.user_id and t.status = 'active'
                  where p.household_id = h.id and p.notify_digest_telegram)
     and not exists (select 1 from private.jobs j where j.dedupe_key = 'weekly_digest:' || h.id || ':' || w.ws)
  on conflict (dedupe_key) where status = 'pending' do nothing;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Те саме, що роблять cron-задачі, — для бота (service_role): Edge Function викликає перед
-- розбором черги, тож без pg_cron (self-hosted) нагадування й дайджести теж працюють.
create or replace function public.bot_run_schedules(p_now timestamptz default now())
returns table (occurrences integer, digests integer)
language sql
security definer
set search_path = ''
as $$
  select private.schedule_recurring(p_now), private.enqueue_weekly_digests(p_now);
$$;

-- ---------- Отримувачі (service_role) -----------------------------------------------------------
-- Нагадування — автору платежу, якщо випадок ще не закрито й нагадування увімкнені.
create or replace function public.bot_recurring_reminder(p_occurrence_id uuid)
returns table (
  occurrence_id uuid,
  payment_id uuid,
  household_id uuid,
  user_id uuid,
  telegram_user_id bigint,
  name text,
  type public.transaction_type,
  amount_minor bigint,
  currency char(3),
  due_date date
)
language sql
stable
security definer
set search_path = ''
as $$
  select o.id, p.id, p.household_id, p.user_id, l.telegram_user_id, p.name, p.type, o.amount_minor, o.currency, o.due_date
    from public.recurring_occurrences o
    join public.recurring_payments p on p.id = o.payment_id
    join public.profiles pr on pr.household_id = p.household_id and pr.user_id = p.user_id
    join public.telegram_links l on l.user_id = p.user_id and l.status = 'active'
   where o.id = p_occurrence_id and o.status = 'pending' and p.active and p.remind
     and pr.notify_recurring_telegram;
$$;

create or replace function public.bot_digest_recipients(p_household_id uuid)
returns table (user_id uuid, telegram_user_id bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select p.user_id, l.telegram_user_id
    from public.profiles p
    join public.telegram_links l on l.user_id = p.user_id and l.status = 'active'
   where p.household_id = p_household_id and p.notify_digest_telegram;
$$;

-- ---------- Дедуплікація push про зміну ціни ----------------------------------------------------
create table public.price_alerts (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- транзакція з новою ціною
  transaction_id uuid not null,
  created_at timestamptz not null default now(),
  unique (user_id, transaction_id),
  foreign key (household_id, transaction_id) references public.transactions (household_id, id) on delete cascade
);
alter table public.price_alerts enable row level security;
revoke all on public.price_alerts from anon, authenticated;
grant select on public.price_alerts to authenticated;
grant insert (household_id, transaction_id) on public.price_alerts to authenticated;
grant all on public.price_alerts to service_role;
create policy price_alerts_select on public.price_alerts for select to authenticated
  using (user_id = (select auth.uid()));
create policy price_alerts_insert on public.price_alerts for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_household_member(household_id)
              and exists (select 1 from public.transactions t where t.id = transaction_id));

-- true — про цю зміну ціни мені ще не повідомляли.
create or replace function public.claim_price_alert(p_transaction_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  hid uuid;
begin
  select t.household_id into hid from public.transactions t where t.id = p_transaction_id;
  if hid is null then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;
  insert into public.price_alerts (household_id, transaction_id) values (hid, p_transaction_id)
  on conflict do nothing;
  return found;
end;
$$;

-- ---------- Гранти й розклад --------------------------------------------------------------------
revoke all on function private.household_today(uuid) from public, anon, authenticated;
revoke all on function private.tg_goals_validate() from public, anon, authenticated;
revoke all on function private.tg_recurring_payments_validate() from public, anon, authenticated;
revoke all on function private.tg_transactions_match_recurring() from public, anon, authenticated;
revoke all on function private.tg_enqueue_price_check() from public, anon, authenticated;
revoke all on function private.schedule_recurring(timestamptz) from public, anon, authenticated;
revoke all on function private.enqueue_weekly_digests(timestamptz) from public, anon, authenticated;
revoke all on function public.bot_recurring_reminder(uuid) from public, anon, authenticated;
revoke all on function public.bot_digest_recipients(uuid) from public, anon, authenticated;
revoke all on function public.bot_run_schedules(timestamptz) from public, anon, authenticated;
grant execute on function public.bot_run_schedules(timestamptz) to service_role;
grant execute on function public.bot_recurring_reminder(uuid) to service_role;
grant execute on function public.bot_digest_recipients(uuid) to service_role;
grant execute on function private.recurring_date(date, text, smallint, integer) to authenticated, service_role;
grant execute on function private.valuation_rate(uuid, char, char, date) to authenticated;

revoke all on function public.my_member_settings(uuid) from public, anon;
revoke all on function public.set_notification_prefs(uuid, boolean, boolean, boolean) from public, anon;
revoke all on function public.list_goals(uuid) from public, anon;
revoke all on function public.record_recurring_occurrence(uuid, bigint, date, uuid) from public, anon;
revoke all on function public.skip_recurring_occurrence(uuid) from public, anon;
revoke all on function public.recurring_commitments(uuid, date, date) from public, anon;
revoke all on function public.claim_price_alert(uuid) from public, anon;
grant execute on function public.my_member_settings(uuid) to authenticated, service_role;
grant execute on function public.set_notification_prefs(uuid, boolean, boolean, boolean) to authenticated, service_role;
grant execute on function public.list_goals(uuid) to authenticated, service_role;
grant execute on function public.record_recurring_occurrence(uuid, bigint, date, uuid) to authenticated, service_role;
grant execute on function public.skip_recurring_occurrence(uuid) to authenticated, service_role;
grant execute on function public.recurring_commitments(uuid, date, date) to authenticated, service_role;
grant execute on function public.claim_price_alert(uuid) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('schedule-recurring', '3 * * * *', $job$select private.schedule_recurring()$job$);
    perform cron.schedule('weekly-digests', '7 * * * *', $job$select private.enqueue_weekly_digests()$job$);
  else
    raise notice 'pg_cron is not available, schedule private.schedule_recurring() and private.enqueue_weekly_digests() hourly';
  end if;
exception when others then
  raise notice 'Phase 7 schedules were not created: %', sqlerrm;
end;
$$;
