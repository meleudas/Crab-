-- SPEC §8.7: користувач B не читає і не змінює дані household A ні в одній таблиці.
begin;
\ir _helpers.psql
select no_plan();

select tests.login_as(tests.id('b_owner'));

-- ---------- SELECT: нічого з household A не видно ----------
select is((select count(*) from public.households where id = tests.id('ha')), 0::bigint, 'B: households A не видно');
select is((select count(*) from public.profiles where household_id = tests.id('ha')), 0::bigint, 'B: profiles A не видно');
select is((select count(*) from public.household_invites where household_id = tests.id('ha')), 0::bigint, 'B: invites A не видно');
select is((select count(*) from public.telegram_links where household_id = tests.id('ha')), 0::bigint, 'B: telegram_links A не видно');
select is((select count(*) from public.accounts where household_id = tests.id('ha')), 0::bigint, 'B: accounts A не видно');
select is((select count(*) from public.categories where household_id = tests.id('ha')), 0::bigint, 'B: categories A не видно');
select is((select count(*) from public.transactions where household_id = tests.id('ha')), 0::bigint, 'B: transactions A не видно');
select is((select count(*) from public.transfers where household_id = tests.id('ha')), 0::bigint, 'B: transfers A не видно');
select is((select count(*) from public.fx_rates where household_id = tests.id('ha')), 0::bigint, 'B: ручні курси A не видно');
select is((select count(*) from public.audit_log where household_id = tests.id('ha')), 0::bigint, 'B: audit_log A не видно');
select throws_ok($$select * from public.telegram_link_tokens$$, '42501', null, 'B: telegram_link_tokens недоступна взагалі');
-- B бачить лише свій household
select results_eq($$select id from public.households$$, array[tests.id('hb')], 'B бачить тільки власний household');

-- ---------- INSERT у household A: заборонено ----------
select throws_ok(format($$insert into public.accounts (household_id, name, type, currency) values (%L, 'X', 'cash', 'UAH')$$, tests.id('ha')),
  '42501', null, 'B: не може створити рахунок в A');
select throws_ok(format($$insert into public.categories (household_id, name) values (%L, 'X')$$, tests.id('ha')),
  '42501', null, 'B: не може створити категорію в A');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor) values (%L, %L, 'expense', 100)$$,
  tests.id('ha'), tests.id('ha_card')), '42501', null, 'B: не може створити транзакцію в A');
select throws_ok(format($$insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor) values (%L, %L, %L, 100)$$,
  tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings')), '42501', null, 'B: не може створити переказ в A');
select throws_ok(format($$insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source) values (%L, 'USD', 'UAH', 1, '2026-11-01', 'manual')$$,
  tests.id('ha')), '42501', null, 'B: не може додати курс в A');
select throws_ok($$insert into public.fx_rates (base_currency, quote_currency, rate, rate_date, source) values ('USD', 'UAH', 1, '2026-11-01', 'nbu')$$,
  '42501', null, 'B: не може писати глобальні курси НБУ');
select throws_ok(format($$insert into public.profiles (household_id, user_id, role, display_name) values (%L, %L, 'owner', 'hack')$$,
  tests.id('ha'), tests.id('b_owner')), '42501', null, 'B: не може вписати себе в A');
select throws_ok(format($$insert into public.households (name) values ('x')$$), '42501', null, 'прямий insert у households заборонено (лише RPC)');
select throws_ok(format($$insert into public.audit_log (household_id, channel, action, entity_type, entity_id) values (%L, 'web', 'insert', 'x', gen_random_uuid())$$,
  tests.id('ha')), '42501', null, 'B: не може писати в audit_log');

-- Посилання зі СВОГО household на рахунок/категорію A блокує складений FK.
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, currency) values (%L, %L, 'expense', 100, 'UAH')$$,
  tests.id('hb'), tests.id('ha_card')), '23503', null, 'B: транзакція в B не може посилатися на рахунок A');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, category_id) values (%L, %L, 'expense', 100, %L)$$,
  tests.id('hb'), tests.id('hb_cash'), tests.id('ha_food')), '23503', null, 'B: транзакція в B не може посилатися на категорію A');
select throws_ok(format($$insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor, to_amount_minor) values (%L, %L, %L, 100, 100)$$,
  tests.id('hb'), tests.id('hb_cash'), tests.id('ha_card')), '23503', null, 'B: переказ із B на рахунок A заборонено');

-- ---------- UPDATE: 0 рядків (RLS тихо фільтрує) ----------
select is(tests.affected(format($$update public.households set name = 'hacked' where id = %L$$, tests.id('ha'))), 0::bigint, 'B: update households A → 0');
select is(tests.affected(format($$update public.profiles set display_name = 'hacked' where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: update profiles A → 0');
select is(tests.affected(format($$update public.accounts set name = 'hacked' where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: update accounts A → 0');
select is(tests.affected(format($$update public.categories set name = 'hacked' where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: update categories A → 0');
select is(tests.affected(format($$update public.transactions set note = 'hacked' where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: update transactions A → 0');
select is(tests.affected(format($$update public.transfers set note = 'hacked' where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: update transfers A → 0');
select is(tests.affected($$update public.telegram_links set status = 'revoked', revoked_at = now()$$), 0::bigint, 'B: update чужих telegram_links → 0');
-- Перенести свій рядок у household A не можна: household_id не входить у гранти на update.
select throws_ok(format($$update public.accounts set household_id = %L where id = %L$$, tests.id('ha'), tests.id('hb_cash')),
  '42501', null, 'B: не може перенести свій рахунок у A');
select throws_ok(format($$update public.transactions set user_id = %L$$, tests.id('a_owner')),
  '42501', null, 'user_id транзакції не змінюється клієнтом');

-- ---------- DELETE: 0 рядків ----------
select throws_ok(format($$delete from public.households where id = %L$$, tests.id('ha')), '42501', null, 'B: жорстке видалення households заборонено');
select is(tests.affected(format($$delete from public.profiles where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: delete profiles A → 0');
select is(tests.affected(format($$delete from public.accounts where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: delete accounts A → 0');
select is(tests.affected(format($$delete from public.categories where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: delete categories A → 0');
select is(tests.affected(format($$delete from public.transactions where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: delete transactions A → 0');
select is(tests.affected(format($$delete from public.transfers where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: delete transfers A → 0');
select is(tests.affected(format($$delete from public.fx_rates where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B: delete fx_rates A → 0');
select is(tests.affected($$delete from public.telegram_links$$), 0::bigint, 'B: delete чужих telegram_links → 0');

-- ---------- RPC з чужим household_id ----------
select throws_ok(format($$select public.account_balances(%L)$$, tests.id('ha')), '42501', null, 'B: account_balances(A) заборонено');
select throws_ok(format($$select * from public.create_household_invite(%L)$$, tests.id('ha')), '42501', null, 'B: не може запросити в A');
select throws_ok(format($$select * from public.create_telegram_link_token(%L)$$, tests.id('ha')), '42501', null, 'B: не може створити Telegram-токен для A');
select throws_ok(format($$select public.consume_telegram_link_token('x', 1)$$), '42501', null, 'клієнт не може викликати consume_telegram_link_token');
select throws_ok($$select private.seed_default_categories(gen_random_uuid())$$, '42501', null, 'private-функції недоступні клієнту');

-- Жоден запит B нічого не змінив у A.
select tests.logout();
select is((select name from public.households where id = tests.id('ha')), 'Дім A', 'назва A не змінилась');
select is((select count(*) from public.transactions where household_id = tests.id('ha') and note = 'hacked'), 0::bigint, 'транзакції A не змінені');
select is((select count(*) from public.accounts where household_id = tests.id('ha')), 2::bigint, 'рахунки A на місці');

-- ---------- anon: нічого, крім довідника валют ----------
select tests.login_anon();
select throws_ok($$select * from public.households$$, '42501', null, 'anon: households недоступні');
select throws_ok($$select * from public.transactions$$, '42501', null, 'anon: transactions недоступні');
select throws_ok($$select * from public.accounts$$, '42501', null, 'anon: accounts недоступні');
select throws_ok($$select public.create_household('x', 'y')$$, '42501', null, 'anon: create_household недоступний');
select is((select count(*) from public.currencies), 4::bigint, 'anon бачить довідник валют (UAH, USD, EUR, PLN)');

-- ---------- Гранти: anon не має прав ні на що, крім читання валют ----------
select is(
  (select array_agg(distinct table_name::text order by table_name::text) from information_schema.role_table_grants
    where grantee = 'anon' and table_schema = 'public'),
  array['currencies'], 'anon має гранти лише на currencies');
select is(
  (select array_agg(distinct privilege_type::text) from information_schema.role_table_grants
    where grantee = 'anon' and table_schema = 'public'),
  array['SELECT'], 'і лише SELECT');
select is(
  (select array_agg(p.proname::text order by p.proname) from pg_proc p
    where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')),
  null, 'anon не може викликати жодну функцію public');

-- ---------- RLS увімкнено на кожній таблиці public ----------
select tests.logout();
select is(
  (select array_agg(c.relname::text order by c.relname) from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity),
  null, 'RLS увімкнено на всіх таблицях public');

select * from finish();
rollback;
