-- Фаза 8: агрегати аналітики збігаються з прямими SQL-підрахунками (5 основних графіків),
-- RLS (member не бачить чужих особистих), фільтри, перемикач валют за курсом НБУ, net worth у часі,
-- публікація Realtime.
begin;
\ir _helpers.psql
select no_plan();

-- чистий набір курсів НБУ (тест у транзакції, відкочується): незалежно від локальних даних
delete from public.fx_rates where source = 'nbu' and household_id is null;

-- курси НБУ: USD 41 (20.11), 42 (21.11); EUR — немає
select is(private.ingest_nbu_rates($$[
  {"r030":840,"txt":"Долар США","rate":41,"cc":"USD","exchangedate":"20.11.2026"},
  {"r030":840,"txt":"Долар США","rate":42,"cc":"USD","exchangedate":"21.11.2026"}
]$$::jsonb), 2, 'курси імпортовано');
select is(private.ingest_nbu_rates(format($$[{"r030":985,"txt":"Злотий","rate":10.5,"cc":"PLN","exchangedate":"%s"}]$$,
  to_char(current_date, 'DD.MM.YYYY'))::jsonb), 1, 'PLN тепер у currencies — імпортується');

select tests.login_as(tests.id('a_owner'));
insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, category_id, merchant)
  values (tests.id('ha'), tests.id('ha_card'), 'expense', 10000, '2026-11-23T10:00:00Z', tests.id('ha_food'), '  СІЛЬПО ');
insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, merchant)
  values (tests.id('ha'), tests.id('ha_card'), 'income', 3000000, '2026-11-05T10:00:00Z', 'ТОВ Ромашка');
insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, category_id)
  values (tests.id('ha'), tests.id('ha_card'), 'expense', 40000, '2026-10-15T10:00:00Z', tests.id('ha_food'));
select tests.remember('deleted', (select id::text from public.transactions where amount_minor = 40000));
insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at)
  values (tests.id('ha'), tests.id('ha_card'), 'expense', 77700, '2026-10-16T10:00:00Z');
update public.transactions set deleted_at = now() where id = tests.id('deleted');

-- 1) підсумок місяця / структура витрат = пряма сума по транзакціях
select results_eq(
  format($$select type::text, category_id, total_minor, tx_count from public.analytics_totals(%L, '2026-11-01', '2026-12-01') order by 1, 2 nulls first$$, tests.id('ha')),
  format($$select type::text, category_id, sum(base_amount_minor)::bigint, count(*) from public.transactions
            where household_id = %L and deleted_at is null and local_date >= '2026-11-01' and local_date < '2026-12-01'
            group by 1, 2 order by 1, 2 nulls first$$, tests.id('ha')),
  'owner: підсумок за категоріями = SQL-перевірка');
select is((select sum(total_minor)::bigint from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01') where type = 'expense'),
  143000::bigint, 'owner бачить усі витрати (і особисті member''а): 1250 + 50 + 30 + 100');

-- 2) cashflow по місяцях (видалені не рахуються)
select results_eq(
  format($$select bucket, type::text, sum(total_minor)::bigint from public.analytics_totals(%L, '2026-10-01', '2026-12-01', 'month') group by 1, 2 order by 1, 2$$, tests.id('ha')),
  $$values ('2026-10-01'::date, 'expense', 77700::bigint), ('2026-11-01'::date, 'expense', 143000::bigint), ('2026-11-01'::date, 'income', 3000000::bigint)$$,
  'cashflow за бюджетними місяцями; видалена транзакція не рахується');

-- 3) динаміка по днях
select results_eq(
  format($$select bucket, sum(total_minor)::bigint from public.analytics_totals(%L, '2026-11-01', '2026-12-01', 'day') where type = 'expense' group by 1 order by 1$$, tests.id('ha')),
  format($$select local_date, sum(base_amount_minor)::bigint from public.transactions
            where household_id = %L and type = 'expense' and deleted_at is null and local_date >= '2026-11-01' and local_date < '2026-12-01'
            group by 1 order by 1$$, tests.id('ha')),
  'витрати по днях = SQL-перевірка');

-- фільтри
select is((select sum(total_minor)::bigint from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01', 'period', null, null, array[tests.id('ha_food')])),
  135000::bigint, 'фільтр категорії');
select is((select sum(total_minor)::bigint from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01', 'period', null, null, null, tests.id('a_member'))),
  3000::bigint, 'фільтр учасника');
select is((select sum(total_minor)::bigint from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01', 'period', null, null, null, null, false)),
  8000::bigint, 'лише особисті');
select is((select count(*) from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01', 'period', null, tests.id('ha_savings'))),
  0::bigint, 'фільтр рахунку');
select throws_ok(format($$select * from public.analytics_totals(%L, '2026-11-01', '2026-12-01', 'week')$$, tests.id('ha')),
  '22023', null, 'невідомий кошик');
select throws_ok(format($$select * from public.analytics_totals(%L, '2026-12-01', '2026-11-01')$$, tests.id('ha')),
  '22023', null, 'порожній період');

-- перемикач валют: кожна транзакція за курсом на свою дату (half-even)
select results_eq(
  format($$select bucket, total_minor, missing_count from public.analytics_totals(%L, '2026-11-20', '2026-11-22', 'day', 'USD') order by 1$$, tests.id('ha')),
  $$values ('2026-11-20'::date, 3049::bigint, 0::bigint), ('2026-11-21'::date, 190::bigint, 0::bigint)$$,
  'USD: 1250 / 41 = 30,49; (50 + 30) / 42 = 1,19 + 0,71');
select results_eq(
  format($$select total_minor, tx_count, missing_count from public.analytics_totals(%L, '2026-11-20', '2026-11-21', 'period', 'EUR')$$, tests.id('ha')),
  $$values (0::bigint, 0::bigint, 1::bigint)$$, 'немає курсу EUR → сума не вигадується, рядок у missing');

-- 4) топ продавців
select results_eq(
  format($$select merchant, total_minor, tx_count from public.analytics_merchants(%L, '2026-11-01', '2026-12-01')$$, tests.id('ha')),
  $$values ('СІЛЬПО'::text, 135000::bigint, 2::bigint)$$,
  'продавці групуються без регістру/пробілів, назва — з останнього запису; доходи не входять');

-- member: RLS
select tests.login_as(tests.id('a_member'));
select is((select sum(total_minor)::bigint from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01') where type = 'expense'),
  138000::bigint, 'member не бачить особистої витрати owner''а');

-- 5) net worth у часі
select tests.login_as(tests.id('a_owner'));
select results_eq(
  format($$select on_date, account_id, balance_minor, value_minor from public.net_worth_series(%L, array['2026-11-19', '2026-11-22']::date[]) order by 1, 2$$, tests.id('ha')),
  format($$select * from (values ('2026-11-19'::date, %1$L::uuid, 3022300::bigint, 3022300::bigint), ('2026-11-19'::date, %2$L::uuid, 0::bigint, 0::bigint),
                  ('2026-11-22'::date, %1$L::uuid, 2869300::bigint, 2869300::bigint),
                  ('2026-11-22'::date, %2$L::uuid, 20000::bigint, 20000::bigint)) v order by 1, 2$$,
    tests.id('ha_card'), tests.id('ha_savings')),
  'баланс на дату: 1000 + 30 000 − 777 (жовтень); 22.11: − 1250 − 80 − переказ 200');
select results_eq(
  format($$select account_id, balance_minor from public.net_worth_series(%L, array[current_date]) order by 1$$, tests.id('ha')),
  format($$select account_id, balance_minor from public.account_balances(%L) order by 1$$, tests.id('ha')),
  'на сьогодні збігається з account_balances');
select is((select sum(value_minor)::bigint from public.net_worth_series(tests.id('ha'), array['2026-11-22']::date[], 'USD')),
  (select private.convert_minor(sum(balance_minor)::bigint, 1 / 42::numeric, 'UAH', 'USD')
     from public.net_worth_series(tests.id('ha'), array['2026-11-22']::date[])) ,
  'net worth у USD за курсом на дату');
select throws_ok(format($$select * from public.net_worth_series(%L, array(select current_date - i from generate_series(1, 61) i))$$, tests.id('ha')),
  '22023', null, 'не більше 60 дат');

select ok((select array_agg(code::text order by code) @> array['PLN', 'UAH'] from public.analytics_currencies(tests.id('ha'))),
  'валюти показу: базова і ті, що мають свіжий курс НБУ');

-- чужий
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.analytics_totals(tests.id('ha'), '2026-11-01', '2026-12-01')), 0::bigint,
  'чужий household — порожньо (RLS)');
select is((select count(*) from public.analytics_merchants(tests.id('ha'), '2026-11-01', '2026-12-01')), 0::bigint, 'і продавців');
select throws_ok(format($$select * from public.net_worth_series(%L, array[current_date])$$, tests.id('ha')),
  '42501', null, 'net worth чужого household — заборонено');
select tests.login_anon();
select throws_ok(format($$select * from public.analytics_totals(%L, '2026-11-01', '2026-12-01')$$, tests.id('ha')),
  '42501', null, 'anon не викликає аналітику');

-- Realtime
select tests.logout();
select ok((select count(*) = 13 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
            and tablename in ('transactions', 'transfers', 'accounts', 'categories', 'budgets', 'budget_limits', 'goals',
                              'goal_contributions', 'recurring_payments', 'recurring_occurrences', 'receipts', 'profiles', 'households')),
  'усі списки в публікації supabase_realtime');

select * from finish();
rollback;
