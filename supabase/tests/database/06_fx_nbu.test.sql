-- Фаза 3: імпорт курсів НБУ, «останній опублікований курс», крос-курси, оцінка рахунків у базовій валюті.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- Імпорт ----------
select tests.as_service_role();
select throws_ok($$select private.ingest_nbu_rates('{"a":1}'::jsonb)$$, '42501', null, 'service_role не викликає private-функції напряму (лише cron/postgres)');
select tests.logout();

-- 21.11.2026 — пʼятниця. GBP немає в currencies → ігнорується.
select is(private.ingest_nbu_rates($$[
  {"r030":840,"txt":"Долар США","rate":41.2345,"cc":"USD","exchangedate":"21.11.2026"},
  {"r030":978,"txt":"Євро","rate":44.5,"cc":"EUR","exchangedate":"21.11.2026"},
  {"r030":826,"txt":"Фунт стерлінгів","rate":52.1,"cc":"GBP","exchangedate":"21.11.2026"}
]$$::jsonb), 2, 'імпортовано лише валюти з довідника');
select is(private.ingest_nbu_rates($$[{"r030":840,"rate":41.3,"cc":"USD","exchangedate":"21.11.2026"}]$$::jsonb), 1,
  'повторний імпорт тієї ж дати — upsert');
select is((select rate from public.fx_rates where source = 'nbu' and base_currency = 'USD' and rate_date = '2026-11-21'), 41.3::numeric,
  'курс оновлено, дубля немає');
select is((select count(*) from public.fx_rates where source = 'nbu' and base_currency = 'USD'), 1::bigint, 'один рядок на дату');
select is((select household_id is null from public.fx_rates where source = 'nbu' limit 1), true, 'курси НБУ глобальні');
select throws_ok($$select private.ingest_nbu_rates('{"a":1}'::jsonb)$$, '22023', null, 'не масив → помилка');
select private.ingest_nbu_rates($$[{"r030":840,"rate":41.2345,"cc":"USD","exchangedate":"21.11.2026"}]$$::jsonb);

-- ---------- Останній опублікований курс ----------
select is((select rate::text || ' ' || rate_date from private.find_nbu_rate('USD', 'UAH', '2026-11-23')), '41.2345000000 2026-11-21',
  'неділя → курс пʼятниці');
select is((select rate::text || ' ' || rate_date from private.find_nbu_rate('USD', 'UAH', '2026-12-31')), '41.2345000000 2026-11-21',
  'без обмеження вікна: останній опублікований');
select is((select count(*) from private.find_nbu_rate('USD', 'UAH', '2026-11-20')), 0::bigint, 'до першої публікації курсу немає');
select is((select rate from private.find_nbu_rate('UAH', 'USD', '2026-11-23')), round(1 / 41.2345, 10), 'зворотний курс');
select is((select rate from private.find_nbu_rate('EUR', 'USD', '2026-11-23')), round(44.5 / 41.2345, 10), 'крос-курс через UAH');
select is((select rate from private.find_nbu_rate('UAH', 'UAH', '2026-11-23')), 1::numeric, 'та сама валюта → 1');
select private.ingest_nbu_rates($$[{"r030":840,"rate":41.5,"cc":"USD","exchangedate":"24.11.2026"}]$$::jsonb);
select is((select rate::text || ' ' || rate_date from private.find_nbu_rate('USD', 'UAH', '2026-11-24')), '41.5000000000 2026-11-24',
  'новий курс з дати публікації');
select is((select rate_date from private.find_nbu_rate('EUR', 'USD', '2026-11-24')), '2026-11-21'::date,
  'дата крос-курсу — найстаріша з двох ніг');

-- ---------- Курс для нових операцій ----------
select tests.login_as(tests.id('a_owner'));
insert into public.accounts (household_id, name, type, currency, opening_balance_minor) values (tests.id('ha'), 'USD', 'cash', 'USD', 10000);
select tests.remember('ha_usd', (select id from public.accounts where household_id = tests.id('ha') and name = 'USD'));
insert into public.accounts (household_id, name, type, currency, opening_balance_minor) values (tests.id('ha'), 'EUR', 'cash', 'EUR', 5000);
select tests.remember('ha_eur', (select id from public.accounts where household_id = tests.id('ha') and name = 'EUR'));

select tests.remember('t_sun', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_usd'), 'expense', 1000, '2026-11-22T10:00:00Z')));
select is((select fx_rate::text || ' ' || fx_rate_source || ' ' || fx_rate_date || ' ' || base_amount_minor from public.transactions where id = tests.id('t_sun')),
  '41.2345000000 nbu 2026-11-21 41234', 'вихідний: курс пʼятниці, base = 10 $ × 41,2345 = 412,345 → half-even 412,34');
select tests.remember('t_man', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_usd'), 'expense', 1000, '2026-11-20T10:00:00Z')));
select is((select fx_rate_source::text || ' ' || base_amount_minor from public.transactions where id = tests.id('t_man')), 'manual 41500',
  'ручний курс household на дату має пріоритет');
select tests.remember('t_eur', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_eur'), 'expense', 100, '2026-11-23T10:00:00Z')));
select is((select base_amount_minor from public.transactions where id = tests.id('t_eur')), 4450::bigint, 'EUR → UAH за НБУ');

-- ---------- Оцінка рахунків ----------
-- USD: 100,00 − 10 − 10 = 80,00 $; EUR: 50,00 − 1 = 49,00 €. Оцінка на 24.11: USD 41,5; EUR 44,5 (21.11).
select is((select base_balance_minor from public.account_valuations(tests.id('ha'), '2026-11-24') where account_id = tests.id('ha_usd')),
  332000::bigint, 'USD-рахунок у гривні за НБУ на дату (8000 × 41,5)');
select is((select fx_rate::text || ' ' || fx_rate_source || ' ' || fx_rate_date from public.account_valuations(tests.id('ha'), '2026-11-24') where account_id = tests.id('ha_usd')),
  '41.5000000000 nbu 2026-11-24', 'курс оцінки — НБУ, видно дату');
select is((select base_balance_minor from public.account_valuations(tests.id('ha'), '2026-11-24') where account_id = tests.id('ha_eur')),
  218050::bigint, 'EUR-рахунок: 4900 × 44,5');
select is((select balance_minor from public.account_valuations(tests.id('ha'), '2026-11-24') where account_id = tests.id('ha_card')),
  (select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_card')), 'гривневий рахунок без змін');
select ok((select fx_rate is null from public.account_valuations(tests.id('ha'), '2026-11-24') where account_id = tests.id('ha_card')),
  'для базової валюти курс не потрібен');
select is((select sum(base_balance_minor)::bigint from public.account_valuations(tests.id('ha'), '2026-11-24')),
  (-53000 + 20000 + 332000 + 218050)::bigint, 'загальний баланс у гривні збігається з ручним підрахунком');
-- до першого курсу НБУ: USD оцінюється за останнім ручним курсом household, EUR — немає курсу
select is((select fx_rate_source::text || ' ' || base_balance_minor from public.account_valuations(tests.id('ha'), '2026-11-20') where account_id = tests.id('ha_usd')),
  'manual 332000', 'без НБУ → останній ручний курс household');
select ok((select base_balance_minor is null from public.account_valuations(tests.id('ha'), '2026-11-20') where account_id = tests.id('ha_eur')),
  'немає жодного курсу → base = null (UI покаже «немає курсу»)');
select ok((select count(*) = 4 from public.account_valuations(tests.id('ha'))), 'без дати — оцінка на сьогодні');

select tests.login_as(tests.id('a_member'));
select is((select sum(base_balance_minor)::bigint from public.account_valuations(tests.id('ha'), '2026-11-24')),
  (-53000 + 20000 + 332000 + 218050)::bigint, 'member бачить той самий загальний баланс');

select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select * from public.account_valuations(%L)$$, tests.id('ha')), '42501', null, 'B: оцінка рахунків A заборонена');
select throws_ok($$select private.request_nbu_rates()$$, '42501', null, 'B не запускає імпорт');
select throws_ok($$insert into public.fx_rates (base_currency, quote_currency, rate, rate_date, source) values ('USD', 'UAH', 1, '2026-11-25', 'nbu')$$,
  '42501', null, 'користувач не пише курси НБУ');

select tests.login_anon();
select throws_ok(format($$select * from public.account_valuations(%L)$$, tests.id('ha')), '42501', null, 'anon: немає доступу');
select tests.logout();

-- ---------- Розклад ----------
select is((select count(*) from cron.job where jobname like 'nbu-rates-%'), 3::bigint, 'pg_cron: запит на завтра, на сьогодні і обробка відповідей');
select ok((select bool_and(processed_at is null) from private.nbu_import_log) is not false, 'журнал імпорту існує');
select is(private.process_nbu_responses(), 0, 'обробка без запитів — no-op');

select * from finish();
rollback;
