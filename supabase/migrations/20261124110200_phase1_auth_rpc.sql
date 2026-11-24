-- =====================================================================================
-- Фаза 1: онбординг household, запрошення другого учасника, токени прив'язки Telegram.
-- Усі RPC — security definer з явними перевірками прав і `search_path = ''`.
--
-- Чому RPC, а не тригер на auth.users: користувач, який приходить за запрошенням, не повинен
-- отримувати «зайвий» порожній household. Web після входу викликає create_household(), якщо
-- у користувача ще немає жодного профілю, або accept_household_invite() за посиланням.
-- =====================================================================================

create extension if not exists pgcrypto with schema extensions;

-- Випадковий токен (hex) і його sha256 для зберігання.
create or replace function private.new_token(p_bytes integer default 24)
returns text
language sql
volatile
set search_path = ''
as $$
  select encode(extensions.gen_random_bytes(p_bytes), 'hex');
$$;

create or replace function private.token_hash(p_token text)
returns bytea
language sql
immutable
set search_path = ''
as $$
  select sha256(convert_to(p_token, 'UTF8'));
$$;

-- ---------- Системні категорії (українською) ------------------------------------------
create or replace function private.seed_default_categories(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tree jsonb := $json$
  [
    {"name": "Їжа", "icon": "🍽️", "kind": "expense", "children": ["Продукти", "Кафе й ресторани", "Доставка їжі"]},
    {"name": "Житло", "icon": "🏠", "kind": "expense", "children": ["Оренда", "Комунальні послуги", "Ремонт і облаштування"]},
    {"name": "Транспорт", "icon": "🚗", "kind": "expense", "children": ["Пальне", "Таксі", "Громадський транспорт", "Обслуговування авто"]},
    {"name": "Здоров'я", "icon": "💊", "kind": "expense", "children": ["Аптека", "Лікарі", "Спорт"]},
    {"name": "Покупки", "icon": "🛍️", "kind": "expense", "children": ["Одяг і взуття", "Техніка", "Побутові товари"]},
    {"name": "Розваги та відпочинок", "icon": "🎉", "kind": "expense", "children": ["Кіно й події", "Хобі", "Подорожі"]},
    {"name": "Зв'язок і підписки", "icon": "📱", "kind": "expense", "children": ["Мобільний зв'язок та інтернет", "Підписки"]},
    {"name": "Освіта", "icon": "📚", "kind": "expense", "children": ["Курси", "Книги"]},
    {"name": "Сім'я та діти", "icon": "👨‍👩‍👧", "kind": "expense", "children": ["Діти", "Подарунки", "Тварини"]},
    {"name": "Фінансові витрати", "icon": "🏦", "kind": "expense", "children": ["Комісії банку", "Податки", "Відсотки за кредитом"]},
    {"name": "Без категорії", "icon": "❔", "kind": "expense", "children": []},
    {"name": "Зарплата", "icon": "💼", "kind": "income", "children": []},
    {"name": "Фріланс і підробіток", "icon": "💻", "kind": "income", "children": []},
    {"name": "Подарунки отримані", "icon": "🎁", "kind": "income", "children": []},
    {"name": "Кешбек і повернення", "icon": "↩️", "kind": "income", "children": []},
    {"name": "Інший дохід", "icon": "➕", "kind": "income", "children": []}
  ]
  $json$;
  node jsonb;
  child text;
  parent_id uuid;
  i integer := 0;
  j integer;
begin
  for node in select * from jsonb_array_elements(tree) loop
    i := i + 1;
    insert into public.categories (household_id, kind, name, icon, is_system, sort_order)
    values (p_household_id, (node ->> 'kind')::public.category_kind, node ->> 'name', node ->> 'icon', true, i * 10)
    returning id into parent_id;
    j := 0;
    for child in select * from jsonb_array_elements_text(node -> 'children') loop
      j := j + 1;
      insert into public.categories (household_id, parent_id, kind, name, is_system, sort_order)
      values (p_household_id, parent_id, (node ->> 'kind')::public.category_kind, child, true, j * 10);
    end loop;
  end loop;
end;
$$;

-- ---------- Створення household -------------------------------------------------------
create or replace function public.create_household(
  p_name text,
  p_display_name text,
  p_base_currency text default 'UAH',
  p_time_zone text default 'Europe/Kyiv',
  p_locale text default 'uk',
  p_month_start_day integer default 1
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  hid uuid;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  insert into public.households (name, base_currency, time_zone, locale, month_start_day, created_by)
  values (p_name, upper(p_base_currency), p_time_zone, p_locale, p_month_start_day, uid)
  returning id into hid;
  insert into public.profiles (household_id, user_id, role, display_name)
  values (hid, uid, 'owner', p_display_name);
  perform private.seed_default_categories(hid);
  return hid;
end;
$$;

-- ---------- Запрошення ----------------------------------------------------------------
create or replace function public.create_household_invite(p_household_id uuid, p_ttl_hours integer default 168)
returns table (invite_id uuid, token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text := private.new_token(24);
begin
  if not private.is_household_owner(p_household_id) then
    raise exception 'Only an owner can invite members' using errcode = '42501';
  end if;
  if p_ttl_hours is null or p_ttl_hours not between 1 and 720 then
    raise exception 'TTL must be between 1 and 720 hours' using errcode = '22023';
  end if;
  return query
  insert into public.household_invites as i (household_id, token_hash, created_by, expires_at)
  values (p_household_id, private.token_hash(t), (select auth.uid()), now() + make_interval(hours => p_ttl_hours))
  returning i.id, t, i.expires_at;
end;
$$;

create or replace function public.accept_household_invite(p_token text, p_display_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  inv public.household_invites;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select * into inv from public.household_invites
   where token_hash = private.token_hash(p_token)
   for update;
  if not found or inv.revoked_at is not null or inv.accepted_at is not null or inv.expires_at <= now() then
    raise exception 'Invite is invalid or expired' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.profiles p where p.household_id = inv.household_id and p.user_id = uid) then
    raise exception 'Already a member of this household' using errcode = '23505';
  end if;
  insert into public.profiles (household_id, user_id, role, display_name)
  values (inv.household_id, uid, inv.role, p_display_name);
  update public.household_invites set accepted_by = uid, accepted_at = now() where id = inv.id;
  return inv.household_id;
end;
$$;

create or replace function public.revoke_household_invite(p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  hid uuid;
begin
  select household_id into hid from public.household_invites where id = p_invite_id;
  if hid is null or not private.is_household_owner(hid) then
    raise exception 'Only an owner can revoke invites' using errcode = '42501';
  end if;
  update public.household_invites set revoked_at = now()
   where id = p_invite_id and revoked_at is null and accepted_at is null;
end;
$$;

-- ---------- Telegram: одноразовий токен для deep-link (TTL 10 хв) ---------------------
-- Web викликає create_telegram_link_token → показує t.me/<bot>?start=<token>.
-- Бот (service_role, фаза 4) викликає consume_telegram_link_token.
create or replace function public.create_telegram_link_token(p_household_id uuid)
returns table (token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  t text := private.new_token(24); -- 48 hex-символів: вміщується в Telegram start-параметр (≤ 64)
begin
  if not private.is_household_member(p_household_id) then
    raise exception 'Not a member of this household' using errcode = '42501';
  end if;
  delete from public.telegram_link_tokens k where k.user_id = uid and k.used_at is null;
  return query
  insert into public.telegram_link_tokens as k (token_hash, user_id, household_id)
  values (private.token_hash(t), uid, p_household_id)
  returning t, k.expires_at;
end;
$$;

create or replace function public.consume_telegram_link_token(
  p_token text,
  p_telegram_user_id bigint,
  p_telegram_username text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  tok public.telegram_link_tokens;
  link_id uuid;
begin
  select * into tok from public.telegram_link_tokens
   where token_hash = private.token_hash(p_token)
   for update;
  if not found or tok.used_at is not null or tok.expires_at <= now() then
    raise exception 'Link token is invalid or expired' using errcode = 'P0002';
  end if;
  update public.telegram_link_tokens set used_at = now() where token_hash = tok.token_hash;
  -- Нова прив'язка замінює попередні активні для цього Telegram-акаунта і цього користувача.
  update public.telegram_links set status = 'revoked', revoked_at = now()
   where status = 'active' and (telegram_user_id = p_telegram_user_id or user_id = tok.user_id);
  insert into public.telegram_links (user_id, household_id, telegram_user_id, telegram_username)
  values (tok.user_id, tok.household_id, p_telegram_user_id, p_telegram_username)
  returning id into link_id;
  return link_id;
end;
$$;

-- ---------- Гранти на RPC -------------------------------------------------------------
revoke execute on function public.create_household(text, text, text, text, text, integer) from public, anon;
revoke execute on function public.create_household_invite(uuid, integer) from public, anon;
revoke execute on function public.accept_household_invite(text, text) from public, anon;
revoke execute on function public.revoke_household_invite(uuid) from public, anon;
revoke execute on function public.create_telegram_link_token(uuid) from public, anon;
revoke execute on function public.consume_telegram_link_token(text, bigint, text) from public, anon, authenticated;

grant execute on function public.create_household(text, text, text, text, text, integer) to authenticated;
grant execute on function public.create_household_invite(uuid, integer) to authenticated;
grant execute on function public.accept_household_invite(text, text) to authenticated;
grant execute on function public.revoke_household_invite(uuid) to authenticated;
grant execute on function public.create_telegram_link_token(uuid) to authenticated;
grant execute on function public.consume_telegram_link_token(text, bigint, text) to service_role;

revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_household_member(uuid) to authenticated;
grant execute on function private.is_household_owner(uuid) to authenticated;
