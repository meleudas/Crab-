-- Монобанк: токен лише у Vault, RLS підключень/операцій, права керування, ідемпотентність
-- вебхука, позначка можливого дубля, очищення Vault при відключенні.
begin;
\ir _helpers.psql
select no_plan();

-- a_member підключає моно в бюджеті A (через Edge Function → service_role)
select tests.as_service_role();
select tests.remember('conn', public.monobank_upsert_connection(
  tests.id('a_member'), tests.id('ha'), 'pgTapTokenNotReal_000000000000000000000',
  jsonb_build_object('clientId', 'mono-client-1', 'name', 'Оля Тест', 'accounts', jsonb_build_array(
    jsonb_build_object('externalId', 'acc-black', 'kind', 'card', 'title', 'Моно · Чорна картка',
                       'currency', 'UAH', 'currencyNumeric', 980, 'balanceMinor', 500000),
    jsonb_build_object('externalId', 'acc-gbp', 'kind', 'card', 'title', 'Моно GBP',
                       'currency', null, 'currencyNumeric', 826, 'balanceMinor', 10)))));
select throws_ok(format($$select public.monobank_upsert_connection(%L, %L, 'pgTapTokenNotReal_000000000000000000000', '{"clientId":"x"}')$$,
  tests.id('b_owner'), tests.id('ha')), '42501', null, 'не учасник бюджету не підключає моно');
select is(public.monobank_connection_token(tests.id('conn')), 'pgTapTokenNotReal_000000000000000000000',
  'service_role дістає токен з Vault');
select tests.logout();

select is((select count(*)::int from vault.secrets where name = 'crab_mono_token_' || tests.val('conn')), 1,
  'токен збережено у Vault');
select ok(not exists (
  select 1 from information_schema.columns
   where table_schema = 'public' and table_name like 'bank_%' and column_name ilike '%token%'),
  'у публічних таблицях банку немає колонок з токеном');
select ok((select (to_jsonb(c)::text not like '%pgTapToken%') from public.bank_connections c where c.id = tests.id('conn')),
  'рядок підключення не містить токена');
select ok(not exists (select 1 from public.audit_log a where a.after::text like '%pgTapToken%'),
  'аудит не містить токена');

-- RLS і права
select tests.login_as(tests.id('a_owner'));
select is((select count(*)::int from public.bank_connections where id = tests.id('conn')), 1, 'власник бачить підключення');
select is((select count(*)::int from public.bank_accounts where connection_id = tests.id('conn')), 2, 'власник бачить картки');
select ok(public.bank_can_manage(tests.id('conn')), 'власник бюджету може керувати');
select throws_ok($$select public.monobank_connection_token(tests.id('conn'))$$, '42501', null,
  'клієнт не дістає токен');
select throws_ok($$select * from public.monobank_claim_imports(5, 0)$$, '42501', null, 'клієнт не забирає імпорт');
select throws_ok($$select public.monobank_webhook('x', 'acc-black', '{}')$$, '42501', null, 'клієнт не імітує вебхук');
select throws_ok($$select * from private.bank_connection_secrets$$, '42501', null, 'секрети недоступні');
select throws_ok(format($$insert into public.bank_connections (household_id, user_id, external_client_id) values (%L, %L, 'z')$$,
  tests.id('ha'), tests.id('a_owner')), '42501', null, 'напряму підключення не створюється');
select throws_ok(format($$update public.bank_accounts set account_id = null where connection_id = %L$$, tests.id('conn')),
  '42501', null, 'напряму привʼязку не змінити');

select tests.login_as(tests.id('b_owner'));
select is((select count(*)::int from public.bank_connections), 0, 'чужий не бачить підключень');
select is((select count(*)::int from public.bank_accounts), 0, 'чужий не бачить карток');
select ok(not public.bank_can_manage(tests.id('conn')), 'чужий не керує');
select throws_ok(format($$select public.configure_bank_connection(%L, '[]', 1)$$, tests.id('conn')), '42501', null,
  'чужий не налаштовує');
select throws_ok(format($$select public.disconnect_bank_connection(%L)$$, tests.id('conn')), '42501', null,
  'чужий не відключає');

-- той, хто підключив, привʼязує чорну картку до «Картка», GBP не підтримується
select tests.login_as(tests.id('a_member'));
select tests.remember('ba_black', (select id::text from public.bank_accounts where external_id = 'acc-black'));
select tests.remember('ba_gbp', (select id::text from public.bank_accounts where external_id = 'acc-gbp'));
select throws_ok(format($$select public.configure_bank_connection(%L, %L::jsonb, 1)$$, tests.id('conn'),
  jsonb_build_array(jsonb_build_object('bank_account_id', tests.id('ba_gbp'), 'mode', 'create'))),
  '22023', null, 'непідтримувана валюта не імпортується');
select throws_ok(format($$select public.configure_bank_connection(%L, '[]', 2)$$, tests.id('conn')),
  '22023', null, 'глибина лише 0/1/3/6/12');
select is((public.configure_bank_connection(tests.id('conn'),
  jsonb_build_array(jsonb_build_object('bank_account_id', tests.id('ba_black'), 'mode', 'link', 'account_id', tests.id('ha_card'))),
  1) ->> 'jobs')::int, 1, 'привʼязка створює задачу імпорту');
select is((select status from public.bank_connections where id = tests.id('conn')), 'active', 'підключення активне');
select tests.login_as(tests.id('a_owner'));
select ok(exists (select 1 from public.audit_log where entity_type = 'bank_accounts' and entity_id = tests.id('ba_black')),
  'привʼязка в аудиті (бачить власник)');

-- вебхук: секрет у шляху, повтор не дублює, можливий дубль позначається
select tests.as_service_role();
select public.monobank_set_webhook(tests.id('conn'), 'hook-secret-for-pgtap-000000000000000000000', 'active');
select is(public.monobank_webhook('wrong-secret', 'acc-black', '{}') ->> 'status', 'unknown_hook', 'чужий секрет');
select is(public.monobank_webhook('hook-secret-for-pgtap-000000000000000000000', 'acc-black',
  '{"id":"st-1","time":"2026-11-20T15:00:00Z","amount":-125000,"hold":true,"balance":375000,"mcc":5411,"description":"Сільпо","category_path":["Їжа","Продукти"]}')
  ->> 'inserted', '1', 'нова операція');
select is(public.monobank_webhook('hook-secret-for-pgtap-000000000000000000000', 'acc-black',
  '{"id":"st-1","time":"2026-11-20T15:00:00Z","amount":-125000,"hold":false,"balance":375000,"mcc":5411,"description":"Сільпо"}')
  ->> 'existing', '1', 'повтор тієї ж операції');
select tests.logout();

select is((select count(*)::int from public.transactions where idempotency_key = 'mono:st-1'), 1, 'одна транзакція');
select is((select count(*)::int from public.bank_items where external_id = 'st-1'), 1, 'одна операція банку');
select is((select hold from public.bank_items where external_id = 'st-1'), false, 'hold оновлено повтором');
select is((select user_id from public.transactions where idempotency_key = 'mono:st-1'), tests.id('a_member'),
  'автор — той, хто підключив');
select is((select c.name from public.transactions t join public.categories c on c.id = t.category_id
            where t.idempotency_key = 'mono:st-1'), 'Продукти', 'MCC → Продукти');
select is((select review_status from public.bank_items where external_id = 'st-1'), 'pending',
  'ручна «Сільпо» тієї ж суми ±1 день → можливий дубль');
select is((select balance_minor from public.bank_accounts where id = tests.id('ba_black')), 375000::bigint,
  'баланс картки з вебхука');

-- сирі операції бачать той, хто підключив, і власник; дубль вирішує той, хто підключив
select tests.login_as(tests.id('b_owner'));
select is((select count(*)::int from public.bank_items), 0, 'чужий не бачить операцій банку');
select tests.login_as(tests.id('a_member'));
select is((select count(*)::int from public.bank_items where external_id = 'st-1'), 1, 'той, хто підключив, бачить');
select lives_ok(format($$select public.resolve_bank_duplicate(%L, 'keep')$$,
  (select id from public.bank_items where external_id = 'st-1')), 'залишити обидві');
select is((select review_status from public.bank_items where external_id = 'st-1'), 'kept', 'дубль переглянуто');

-- відключення (власник): токен і секрет вебхука видалено, операції лишились
select tests.login_as(tests.id('a_owner'));
select lives_ok(format($$select public.disconnect_bank_connection(%L)$$, tests.id('conn')), 'власник відключає');
select tests.logout();
select is((select count(*)::int from vault.secrets where name = 'crab_mono_token_' || tests.val('conn')), 0,
  'токен видалено з Vault');
select is((select status from public.bank_connections where id = tests.id('conn')), 'disconnected', 'статус');
select is((select count(*)::int from public.bank_import_jobs where connection_id = tests.id('conn') and status = 'cancelled'), 1,
  'імпорт скасовано');
select is((select count(*)::int from public.transactions where idempotency_key = 'mono:st-1' and deleted_at is null), 1,
  'імпортовані операції лишились');
select tests.as_service_role();
select is(public.monobank_webhook('hook-secret-for-pgtap-000000000000000000000', 'acc-black', '{}') ->> 'status',
  'unknown_hook', 'вебхук після відключення не приймається');
select tests.logout();

select * from finish();
rollback;
