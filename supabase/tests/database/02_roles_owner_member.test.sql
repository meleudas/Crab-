-- SPEC §3: owner vs member, запрошення, Telegram-токени, баланси.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- Онбординг ----------
select tests.login_as(tests.id('a_owner'));
select is((select role::text from public.profiles where user_id = tests.id('a_owner') and household_id = tests.id('ha')), 'owner', 'творець household — owner');
select is((select count(*) from public.categories where household_id = tests.id('ha') and parent_id is null and kind = 'expense'), 11::bigint, '11 базових категорій витрат');
select is((select count(*) from public.categories where household_id = tests.id('ha') and kind = 'income'), 5::bigint, '5 категорій доходів');
select ok((select count(*) from public.categories where household_id = tests.id('ha') and parent_id is not null) >= 20, 'є підкатегорії');
select ok((select bool_and(is_system) from public.categories where household_id = tests.id('ha')), 'сід-категорії системні');
select is((select base_currency::text || '/' || time_zone || '/' || locale from public.households where id = tests.id('ha')),
  'UAH/Europe/Kyiv/uk', 'налаштування household за замовчуванням');
select throws_ok($$select public.create_household('x', 'y', 'GBP')$$, '23503', null, 'невідома валюта household відхиляється');
select throws_ok($$select public.create_household('x', 'y', 'UAH', 'Mars/Base')$$, '22023', null, 'невідома таймзона відхиляється');

-- ---------- Запрошення ----------
select is((select count(*) from public.profiles where household_id = tests.id('ha')), 2::bigint, 'після запрошення в A два учасники');
select is((select role::text from public.profiles where user_id = tests.id('a_member')), 'member', 'запрошений — member');
select is((select count(*) from public.household_invites where household_id = tests.id('ha') and accepted_at is not null), 1::bigint, 'owner бачить прийняте запрошення');
select tests.remember('invite2', (select token from public.create_household_invite(tests.id('ha'))));
select tests.remember('invite3', (select token from public.create_household_invite(tests.id('ha'))));
select lives_ok(format($$select public.revoke_household_invite(%L)$$,
  (select id from public.household_invites where household_id = tests.id('ha') and accepted_at is null order by created_at limit 1)),
  'owner може відкликати запрошення');
select throws_ok(format($$select * from public.create_household_invite(%L, 0)$$, tests.id('ha')), '22023', null, 'TTL запрошення валідується');

select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.accept_household_invite(%L, 'ще раз')$$, tests.val('invite_a')), 'P0002', null, 'використане запрошення не працює вдруге');
select throws_ok($$select public.accept_household_invite('nope', 'x')$$, 'P0002', null, 'неіснуюче запрошення');
select throws_ok(format($$select * from public.create_household_invite(%L)$$, tests.id('ha')), '42501', null, 'member не може запрошувати');
select is((select count(*) from public.household_invites), 0::bigint, 'member не бачить запрошень');

select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.accept_household_invite(%L, 'B')$$, tests.val('invite2')), 'P0002', null, 'відкликане запрошення не працює');
-- прострочене
select tests.logout();
update public.household_invites set expires_at = now() - interval '1 minute', created_at = now() - interval '1 day'
 where token_hash = private.token_hash(tests.val('invite3'));
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.accept_household_invite(%L, 'B')$$, tests.val('invite3')), 'P0002', null, 'прострочене запрошення не працює');

-- ---------- Member: права ----------
select tests.login_as(tests.id('a_member'));
select is((select count(*) from public.households where id = tests.id('ha')), 1::bigint, 'member бачить household');
select is(tests.affected(format($$update public.households set name = 'member rename', month_start_day = 25 where id = %L$$, tests.id('ha'))), 0::bigint,
  'member не змінює налаштування household');
select throws_ok(format($$select public.delete_household(%L)$$, tests.id('ha')), '42501', null, 'member не видаляє household');
select throws_ok(format($$update public.profiles set role = 'owner' where user_id = %L$$, tests.id('a_member')), '42501', null, 'member не може підвищити себе до owner');
select is(tests.affected(format($$update public.profiles set display_name = 'hack' where user_id = %L$$, tests.id('a_owner'))), 0::bigint, 'member не змінює профіль owner''а');
select is(tests.affected(format($$update public.profiles set display_name = 'Оля К.' where user_id = %L$$, tests.id('a_member'))), 1::bigint, 'member змінює своє ім''я');
select is(tests.affected(format($$delete from public.profiles where user_id = %L$$, tests.id('a_owner'))), 0::bigint, 'member не видаляє owner''а');
select is((select count(*) from public.audit_log), 0::bigint, 'member не читає audit_log');

-- транзакції: свої + спільні
select is((select count(*) from public.transactions where household_id = tests.id('ha')), 2::bigint, 'member бачить спільну + свою особисту');
select is((select count(*) from public.transactions where note = 'особисте owner'), 0::bigint, 'member не бачить особисту транзакцію owner''а');
select is(tests.affected($$update public.transactions set note = 'спільна, правка member' where is_shared$$), 1::bigint, 'member редагує спільну транзакцію');
select is(tests.affected($$delete from public.transactions$$), 0::bigint, 'member не робить жорстке видалення');
select is(tests.affected($$update public.transactions set deleted_at = now() where note = 'особисте member'$$), 1::bigint, 'member робить soft delete своєї');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, user_id) values (%L, %L, 'expense', 100, %L)$$,
  tests.id('ha'), tests.id('ha_card'), tests.id('a_owner')), '42501', null, 'member не створює транзакцію від імені owner''а');
select lives_ok(format($$insert into public.accounts (household_id, name, type, currency) values (%L, 'Готівка Олі', 'cash', 'UAH')$$, tests.id('ha')),
  'member створює рахунок');
select lives_ok(format($$insert into public.categories (household_id, name) values (%L, 'Кава')$$, tests.id('ha')), 'member створює категорію');
select throws_ok(format($$insert into public.categories (household_id, name, is_system) values (%L, 'Sys', true)$$, tests.id('ha')), '42501', null,
  'member не створює системну категорію');
select is(tests.affected(format($$update public.categories set name = 'Їдло' where household_id = %L and name = 'Продукти'$$, tests.id('ha'))), 0::bigint,
  'member не перейменовує системну категорію');
select is(tests.affected(format($$update public.categories set name = 'Кава й чай' where household_id = %L and name = 'Кава'$$, tests.id('ha'))), 1::bigint,
  'member перейменовує кастомну категорію');
select is(tests.affected($$delete from public.accounts$$), 0::bigint, 'member не видаляє рахунки жорстко');
select is((select count(*) from public.telegram_links), 1::bigint, 'member бачить свою Telegram-прив''язку');

-- баланс рахує всі транзакції, навіть невидимі member'у
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_card')),
  (100000 - 125000 - 5000 - 20000)::bigint, 'баланс картки однаковий для member (з особистою витратою owner''а, без soft-deleted)');

-- ---------- Owner: права ----------
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.transactions where household_id = tests.id('ha') and deleted_at is null), 2::bigint,
  'owner бачить спільну + свою особисту (особиста member''а soft-deleted)');
select is((select count(*) from public.transactions where household_id = tests.id('ha')), 3::bigint, 'owner бачить усі транзакції household');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_card')),
  -50000::bigint, 'баланс картки однаковий для owner');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_savings')),
  20000::bigint, 'переказ збільшив баланс накопичувального');
select is(tests.affected(format($$update public.households set month_start_day = 25 where id = %L$$, tests.id('ha'))), 1::bigint, 'owner змінює налаштування');
select ok((select count(*) from public.audit_log where household_id = tests.id('ha')) > 0, 'owner читає audit_log');
select is((select channel::text from public.audit_log where entity_type = 'households' and action = 'update' order by id desc limit 1), 'web',
  'аудит фіксує канал web для користувача');
select is((select actor_user_id from public.audit_log where entity_type = 'households' and action = 'update' order by id desc limit 1), tests.id('a_owner'),
  'аудит фіксує актора');
select is((select count(*) from public.audit_log where entity_type = 'transactions' and action = 'soft_delete'), 1::bigint, 'soft delete логуються окремою дією');
select is((select count(*) from public.telegram_links), 0::bigint, 'owner не бачить Telegram-прив''язку member''а');
select throws_ok(format($$update public.profiles set role = 'member' where user_id = %L$$, tests.id('a_owner')), '23514', null,
  'останній owner не може понизити себе, поки є інші учасники');
select is(tests.affected(format($$update public.profiles set role = 'owner' where user_id = %L$$, tests.id('a_member'))), 1::bigint, 'owner призначає іншого owner''а');
select is(tests.affected(format($$update public.profiles set role = 'member' where user_id = %L$$, tests.id('a_owner'))), 1::bigint,
  'після цього колишній owner може стати member');
select tests.login_as(tests.id('a_member'));
select lives_ok(format($$select tests.confirm_execute('remove_member', %L, array[%L]::uuid[])$$, tests.id('ha'), tests.id('a_owner')),
  'новий owner видаляє учасника після підтвердження з пошти');
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.households where id = tests.id('ha')), 0::bigint, 'видалений учасник втрачає доступ');

-- ---------- Telegram-токени ----------
select tests.login_as(tests.id('b_owner'));
select tests.remember('tok1', (select token from public.create_telegram_link_token(tests.id('hb'))));
select ok(length(tests.val('tok1')) between 32 and 64, 'токен вміщується в Telegram start-параметр');
select tests.logout();
select is((select count(*) from public.telegram_link_tokens where user_id = tests.id('b_owner')), 1::bigint, 'токен збережено (як хеш)');
select is((select count(*) from public.telegram_link_tokens where token_hash = convert_to(tests.val('tok1'), 'UTF8')), 0::bigint, 'сирий токен не зберігається');
select ok((select expires_at - created_at = interval '10 minutes' from public.telegram_link_tokens where user_id = tests.id('b_owner')), 'TTL токена 10 хв');
select tests.login_as(tests.id('b_owner'));
select tests.remember('tok2', (select token from public.create_telegram_link_token(tests.id('hb'))));
select tests.logout();
select is((select count(*) from public.telegram_link_tokens where user_id = tests.id('b_owner')), 1::bigint, 'новий токен замінює попередній невикористаний');
select tests.as_service_role();
select throws_ok(format($$select public.consume_telegram_link_token(%L, 222)$$, tests.val('tok1')), 'P0002', null, 'замінений токен недійсний');
select lives_ok(format($$select public.consume_telegram_link_token(%L, 222, 'b_tg')$$, tests.val('tok2')), 'сервер прив''язує Telegram за токеном');
select throws_ok(format($$select public.consume_telegram_link_token(%L, 222)$$, tests.val('tok2')), 'P0002', null, 'токен одноразовий');
select tests.logout();
update public.telegram_link_tokens set created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute' where user_id = tests.id('b_owner');
select tests.login_as(tests.id('b_owner'));
select tests.remember('tok3', (select token from public.create_telegram_link_token(tests.id('hb'))));
select tests.logout();
update public.telegram_link_tokens set created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute' where used_at is null and user_id = tests.id('b_owner');
select tests.as_service_role();
select throws_ok(format($$select public.consume_telegram_link_token(%L, 333)$$, tests.val('tok3')), 'P0002', null, 'прострочений токен недійсний');
-- той самий Telegram-акаунт, прив'язаний раніше до A-member, переходить до B: стара прив'язка відкликається
select tests.logout();
select tests.login_as(tests.id('b_owner'));
select tests.remember('tok4', (select token from public.create_telegram_link_token(tests.id('hb'))));
select tests.as_service_role();
select lives_ok(format($$select public.consume_telegram_link_token(%L, 111111)$$, tests.val('tok4')), 'повторна прив''язка Telegram-акаунта');
select is((select count(*) from public.telegram_links where telegram_user_id = 111111 and status = 'active'), 1::bigint, 'один активний зв''язок на Telegram-акаунт');
select is((select count(*) from public.telegram_links where user_id = tests.id('b_owner') and status = 'active'), 1::bigint, 'один активний зв''язок на користувача');
select tests.logout();
select throws_ok(format($$insert into public.telegram_links (user_id, household_id, telegram_user_id) values (%L, %L, 111111)$$,
  tests.id('b_owner'), tests.id('hb')), '23505', null, 'унікальність активного telegram_user_id');

-- ---------- Видалення household (soft, 30 днів на відновлення; детально — у 04) ----------
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$delete from public.households where id = %L$$, tests.id('hb')), '42501', null, 'жорстке видалення household клієнтом заборонене');
select throws_ok(format($$select public.delete_household(%L)$$, tests.id('hb')), '42501', null, 'без підтвердження з пошти household не видаляється');
select lives_ok(format($$select tests.confirm_execute('delete_household', %L, array[%L]::uuid[])$$, tests.id('hb'), tests.id('hb')), 'owner видаляє household після підтвердження (soft delete)');
select is((select count(*) from public.accounts where household_id = tests.id('hb')), 0::bigint, 'дані видаленого household недоступні');
select tests.logout();
select is((select count(*) from public.accounts where household_id = tests.id('hb')), 1::bigint, 'дані фізично збережені для відновлення');

select * from finish();
rollback;
