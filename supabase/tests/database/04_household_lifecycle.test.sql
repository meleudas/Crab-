-- Фаза 2: soft delete household з 30 днями на відновлення, вихід останнього учасника,
-- поточний household і перемикач.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- Поточний household ----------
select tests.login_as(tests.id('a_member'));
select is((select current_household_id from public.user_preferences), tests.id('ha'), 'прийняте запрошення робить household поточним');
select tests.login_as(tests.id('a_owner'));
select tests.remember('ha2', public.create_household('Дача', 'Максим'));
select is((select current_household_id from public.user_preferences), tests.id('ha2'), 'новий household стає поточним');
select is((select count(*) from public.my_households()), 2::bigint, 'my_households: обидва household користувача');
select is((select name from public.my_households() where is_current), 'Дача', 'my_households позначає поточний');
select lives_ok(format($$select public.set_current_household(%L)$$, tests.id('ha')), 'перемикання household');
select is((select name from public.my_households() where is_current), 'Дім A', 'поточний household змінено');
select throws_ok(format($$select public.set_current_household(%L)$$, tests.id('hb')), '42501', null, 'не можна зробити поточним чужий household');
select is(tests.affected(format($$update public.user_preferences set locale = 'en' where user_id = %L$$, tests.id('b_owner'))), 0::bigint,
  'чужі налаштування не змінюються');
select throws_ok(format($$update public.user_preferences set current_household_id = %L$$, tests.id('hb')), '42501', null,
  'current_household_id змінюється лише через RPC');
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.user_preferences where user_id = tests.id('a_owner')), 0::bigint, 'B не бачить налаштувань A');
select is((select count(*) from public.my_households()), 1::bigint, 'B бачить лише свій household');

-- ---------- Soft delete + restore ----------
select tests.login_as(tests.id('a_owner'));
select lives_ok(format($$select tests.confirm_execute('delete_household', %L, array[%L]::uuid[])$$, tests.id('ha2'), tests.id('ha2')), 'owner видаляє household після підтвердження');
select ok((select deleted_at is not null from public.my_households() where household_id = tests.id('ha2')), 'видалений household видно owner''у як видалений');
select is((select count(*) from public.categories where household_id = tests.id('ha2')), 0::bigint, 'дані видаленого household недоступні');
select throws_ok(format($$insert into public.accounts (household_id, name, type, currency) values (%L, 'x', 'cash', 'UAH')$$, tests.id('ha2')),
  '42501', null, 'у видалений household не можна писати');
select throws_ok(format($$select public.set_current_household(%L)$$, tests.id('ha2')), '42501', null, 'видалений household не може бути поточним');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.restore_household(%L)$$, tests.id('ha2')), '42501', null, 'чужий не може відновити household');
select tests.login_as(tests.id('a_owner'));
select lives_ok(format($$select public.restore_household(%L)$$, tests.id('ha2')), 'owner відновлює household');
select ok((select count(*) from public.categories where household_id = tests.id('ha2')) > 0, 'дані знову доступні після відновлення');
select tests.logout();
select is((select count(*) from public.audit_log where entity_type = 'households' and entity_id = tests.id('ha2') and action in ('soft_delete', 'restore')), 2::bigint,
  'видалення й відновлення в аудиті');

-- вікно 30 днів
update public.households set deleted_at = now() - interval '31 days' where id = tests.id('ha2');
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.restore_household(%L)$$, tests.id('ha2')), '42501', null, 'після 30 днів відновити не можна');
select is((select count(*) from public.my_households() where household_id = tests.id('ha2')), 0::bigint, 'прострочений household зникає з перемикача');
select tests.logout();
select is(private.purge_deleted_households(), 1, 'purge видаляє household старші за 30 днів');
select is((select count(*) from public.households where id = tests.id('ha2')), 0::bigint, 'household фізично видалено');
select is((select count(*) from public.categories where household_id = tests.id('ha2')), 0::bigint, 'його дані видалено каскадно');
select is(private.purge_deleted_households(), 0, 'активні household purge не чіпає');
select tests.login_as(tests.id('a_owner'));
select throws_ok($$select private.purge_deleted_households()$$, '42501', null, 'клієнт не викликає purge');

-- ---------- Вихід останнього учасника ----------
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$delete from public.profiles where user_id = %L$$, tests.id('b_owner')), '42501', null,
  'без підтвердження з пошти останній учасник не виходить');
select lives_ok(format($$select tests.confirm_execute('remove_member', %L, array[%L]::uuid[])$$, tests.id('hb'), tests.id('b_owner')),
  'останній учасник виходить після підтвердження');
select tests.logout();
select is((select count(*) from public.profiles where user_id = tests.id('b_owner') and household_id = tests.id('hb')), 1::bigint,
  'профіль лишається, щоб відновити household');
select ok((select deleted_at is not null from public.households where id = tests.id('hb')), 'household soft-deleted після виходу останнього учасника');
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.my_households() where deleted_at is not null), 1::bigint, 'він може побачити household як видалений');
select lives_ok(format($$select public.restore_household(%L)$$, tests.id('hb')), 'і відновити його протягом 30 днів');
select is((select count(*) from public.accounts where household_id = tests.id('hb')), 1::bigint, 'дані на місці');

-- member виходить, коли є інші учасники — звичайне видалення профілю
select tests.login_as(tests.id('a_member'));
select lives_ok(format($$select tests.confirm_execute('remove_member', %L, array[%L]::uuid[])$$, tests.id('ha'), tests.id('a_member')), 'member виходить з household після підтвердження');
select is((select count(*) from public.households where id = tests.id('ha')), 0::bigint, 'і втрачає доступ');
select tests.logout();
select ok((select deleted_at is null from public.households where id = tests.id('ha')), 'household лишився активним для owner''а');

-- видалення акаунта (auth.users) останнього учасника: каскад дозволений, household soft-deleted
delete from auth.users where id = tests.id('b_owner');
select ok((select deleted_at is not null from public.households where id = tests.id('hb')), 'household сироти soft-deleted і чекає purge');

select * from finish();
rollback;
