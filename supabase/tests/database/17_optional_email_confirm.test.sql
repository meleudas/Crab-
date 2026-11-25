-- Режим без пошти: критичні дії потребують точної назви; клієнт не вмикає доставку.
begin;
\ir _helpers.psql
select no_plan();

-- клієнт не перемикає прапорець
select tests.login_as(tests.id('a_owner'));
select throws_ok($$select public.set_destructive_email_delivery(true)$$, '42501', null,
  'користувач не вмикає доставку пошти');

select tests.set_email_delivery(false);

-- превʼю показує режим введення назви і точну фразу
select is((select public.preview_destructive_action('delete_household', tests.id('ha'))) ->> 'requires_email',
  'false', 'без доставки пошти лист не вимагається');
select is((select public.preview_destructive_action('delete_household', tests.id('ha'))) ->> 'requires_typed_confirm',
  'true', 'потрібне введення назви');
select is((select public.preview_destructive_action('delete_household', tests.id('ha'))) ->> 'confirm_phrase',
  'Дім A', 'фраза — поточна назва');

-- без назви / з іншим регістром критичне видалення заборонене
select throws_ok(format($$select public.execute_destructive_action('delete_household', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('ha')),
  '22023', null, 'без введеної назви household не видаляється');
select throws_ok(format($$select public.execute_destructive_action('delete_household', %L, array[%L]::uuid[], 'дім a')$$,
  tests.id('ha'), tests.id('ha')),
  '22023', null, 'назва в іншому регістрі не проходить');
select is((select deleted_at is null from public.households where id = tests.id('ha')), true,
  'household лишився');

-- рахунок з операціями: назва обовʼязкова («Картка»)
select throws_ok(format($$select public.execute_destructive_action('archive_account', %L, array[%L]::uuid[], 'картка')$$,
  tests.id('ha'), tests.id('ha_card')),
  '22023', null, 'рахунок: регістр назви має збігатися');
select lives_ok(format($$select public.execute_destructive_action('archive_account', %L, array[%L]::uuid[], 'Картка')$$,
  tests.id('ha'), tests.id('ha_card')),
  'рахунок з операціями архівується після точної назви');
select ok((select deleted_at is not null from public.accounts where id = tests.id('ha_card')),
  'рахунок в архіві');

select lives_ok(format($$select public.execute_destructive_action('delete_household', %L, array[%L]::uuid[], 'Дім A')$$,
  tests.id('ha'), tests.id('ha')),
  'точна назва видаляє household');
select ok((select deleted_at is not null from public.households where id = tests.id('ha')),
  'household soft-deleted після введення назви');

-- порожній рахунок і далі без фрази
select tests.login_as(tests.id('b_owner'));
insert into public.accounts (household_id, name, type, currency)
  values (tests.id('hb'), 'Порожній опц', 'cash', 'UAH');
select tests.remember('hb_empty', (select id::text from public.accounts where name = 'Порожній опц' and household_id = tests.id('hb')));
select lives_ok(format($$select public.execute_destructive_action('archive_account', %L, array[%L]::uuid[])$$,
  tests.id('hb'), tests.id('hb_empty')),
  'порожній рахунок — без фрази');

-- після ввімкнення доставки знову потрібен лист, а не лише назва
select tests.set_email_delivery(true);
select throws_ok(format($$select public.execute_destructive_action('delete_household', %L, array[%L]::uuid[], 'Дім B')$$,
  tests.id('hb'), tests.id('hb')),
  '42501', null, 'коли пошта налаштована, назви недостатньо');
select is((select public.preview_destructive_action('delete_household', tests.id('hb'))) ->> 'requires_email',
  'true', 'превʼю знову вимагає лист');

-- service_role може перемкнути прапорець (private.* читаємо вже як postgres)
select tests.as_service_role();
select lives_ok($$select public.set_destructive_email_delivery(false)$$, 'service_role вимикає доставку');
select tests.logout();
select is(private.destructive_email_delivery(), false, 'прапорець вимкнено через setter');
select tests.as_service_role();
select lives_ok($$select public.set_destructive_email_delivery(true)$$, 'service_role вмикає доставку');
select tests.logout();
select is(private.destructive_email_delivery(), true, 'прапорець увімкнено');

select * from finish();
rollback;
