-- Фази 3–4: бюджети, ліміти по місяцях з історією, права (усі учасники) і системні категорії.
begin;
\ir _helpers.psql
select no_plan();

select tests.remember('hb_cat', (select id from public.categories where household_id = tests.id('hb') and kind = 'expense' limit 1));
select tests.login_as(tests.id('a_owner'));
select tests.remember('ha_food_root', (select id from public.categories where household_id = tests.id('ha') and name = 'Їжа'));
select tests.remember('ha_salary', (select id from public.categories where household_id = tests.id('ha') and name = 'Зарплата'));

-- ---------- створення (ліміт на місяць через set_budget_limit) ----------
select tests.remember('b_total', (select budget_id from public.set_budget_limit(tests.id('ha'), null, '2026-11-01', 150000)));
select tests.remember('b_food', (select budget_id from public.set_budget_limit(tests.id('ha'), tests.id('ha_food_root'), '2026-11-01', 100000)));
select public.set_budget_limit(tests.id('ha'), tests.id('ha_food'), '2026-11-01', 200000, 50::smallint);
select is((select count(*) from public.budgets where household_id = tests.id('ha')), 3::bigint, 'owner створює загальний і категорійні бюджети');
select is((select count(*) from public.budget_limits where household_id = tests.id('ha')), 3::bigint, 'по ліміту на листопад');
select is((select budget_id from public.set_budget_limit(tests.id('ha'), null, '2026-11-01', 150000)), tests.id('b_total'),
  'повторний виклик для того ж місяця — той самий бюджет');
select is((select count(*) from public.budget_limits where budget_id = tests.id('b_total')), 1::bigint, '… і той самий запис ліміту');
select throws_ok(format($$insert into public.budgets (household_id, category_id) values (%L, null)$$, tests.id('ha')),
  '23505', null, 'другий активний загальний бюджет → дубль');
select throws_ok(format($$select public.set_budget_limit(%L, %L, '2026-11-01', 1)$$, tests.id('ha'), tests.id('ha_salary')),
  '23514', null, 'бюджет на категорію доходів → помилка');
select throws_ok(format($$select public.set_budget_limit(%L, null, '2026-11-01', 0)$$, tests.id('ha')), '22023', null, 'ліміт > 0');
select throws_ok(format($$select public.set_budget_limit(%L, null, '2026-11-15', 1)$$, tests.id('ha')), '22023', null, 'місяць — перший день місяця');
select throws_ok(format($$select public.set_budget_limit(%L, %L, '2026-11-01', 1)$$, tests.id('ha'), tests.id('hb_cat')),
  '23503', null, 'категорія іншого household → FK');
select throws_ok(format($$update public.budgets set category_id = %L where id = %L$$, tests.id('ha_food'), tests.id('b_total')),
  '42501', null, 'категорію бюджету не змінити (немає гранту)');
select throws_ok(format($$update public.budget_limits set month = '2026-12-01' where budget_id = %L$$, tests.id('b_total')),
  '42501', null, 'місяць ліміту не змінити (немає гранту)');

-- ---------- стан за листопад (owner бачить усі транзакції) ----------
-- Сценарій: 1250,00 «Продукти» (спільна), 50,00 особиста owner'а, 30,00 особиста member'а (без категорій).
select results_eq(format($$select spent_minor, status, limit_month from public.budget_status(%L, '2026-11-01', '2026-12-01') where budget_id = %L$$, tests.id('ha'), tests.id('b_total')),
  $$values (133000::bigint, 'warning', '2026-11-01'::date)$$, 'загальний: 1330 з 1500 → попередження (≥80%%)');
select results_eq(format($$select spent_minor, remaining_minor, used_pct, status from public.budget_status(%L, '2026-11-01', '2026-12-01') where budget_id = %L$$, tests.id('ha'), tests.id('b_food')),
  $$values (125000::bigint, -25000::bigint, 125.0, 'exceeded')$$, 'Їжа включає підкатегорії: 1250 з 1000 → перевищено');
select is((select status from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id = tests.id('ha_food')), 'warning',
  'Продукти 62,5% при порозі 50% → попередження');
select is((select count(*) from public.budget_status(tests.id('ha'), '2026-10-01', '2026-11-01')), 0::bigint,
  'жовтень: лімітів ще не було — бюджети не показуються');
select public.set_budget_limit(tests.id('ha'), tests.id('ha_food_root'), '2026-11-01', 125000);
select is((select used_pct::text || ' ' || status from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where budget_id = tests.id('b_food')),
  '100.0 warning', 'рівно 100% — ще не перевищення');
-- переказ і дохід не впливають на бюджет
select public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings'), 99999, p_occurred_at => '2026-11-22T10:00:00Z');
select public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'income', 99999, '2026-11-22T10:00:00Z', p_category_id => tests.id('ha_salary'));
select is((select spent_minor from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where budget_id = tests.id('b_total')), 133000::bigint,
  'перекази і доходи не рахуються у витрати бюджету');
-- видалена транзакція не рахується, нова — рахується
select tests.remember('t_new', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 100, '2026-11-22T10:00:00Z', p_category_id => tests.id('ha_food'))));
select is((select status from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where budget_id = tests.id('b_food')), 'exceeded',
  '+1 грн → перевищено');
select public.delete_transaction(tests.id('t_new'));
select is((select status from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where budget_id = tests.id('b_food')), 'warning',
  'видалена транзакція не рахується');

-- ---------- історія лімітів по місяцях ----------
select is((select amount_minor || ' ' || limit_month from public.budget_status(tests.id('ha'), '2026-12-01', '2027-01-01') where budget_id = tests.id('b_food')),
  '125000 2026-11-01', 'грудень без власного ліміту успадковує листопадовий');
select public.set_budget_limit(tests.id('ha'), tests.id('ha_food_root'), '2027-01-01', 300000);
select is((select amount_minor from public.budget_status(tests.id('ha'), '2027-02-01', '2027-03-01') where budget_id = tests.id('b_food')), 300000::bigint,
  'лютий успадковує січневий');
select is((select amount_minor from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where budget_id = tests.id('b_food')), 125000::bigint,
  'новий ліміт не змінює минулі місяці');
select is((select amount_minor from public.budget_status(tests.id('ha'), '2026-12-01', '2027-01-01') where budget_id = tests.id('b_food')), 125000::bigint,
  'грудень — як і раніше, листопадовий');
delete from public.budget_limits where budget_id = tests.id('b_food') and month = '2027-01-01';
select is((select amount_minor from public.budget_status(tests.id('ha'), '2027-02-01', '2027-03-01') where budget_id = tests.id('b_food')), 125000::bigint,
  'після видалення січневого ліміту лютий знову успадковує листопадовий');
select is(private.budget_month_of('2026-10-26', 25::smallint), '2026-11-01'::date, 'мітка місяця: 26.10 при старті 25 → листопад');
select is(private.budget_month_of('2026-11-24', 25::smallint), '2026-11-01'::date, 'мітка місяця: 24.11 при старті 25 → листопад');
select is(private.budget_month_of('2026-11-24', 1::smallint), '2026-11-01'::date, 'мітка місяця: старт 1 → календарний');

-- soft delete і повторне створення
update public.budgets set deleted_at = now() where id = tests.id('b_total');
select throws_ok(format($$insert into public.budget_limits (household_id, budget_id, month, amount_minor) values (%L, %L, '2027-05-01', 1)$$, tests.id('ha'), tests.id('b_total')),
  '23514', null, 'ліміт для архівованого бюджету не додати');
select lives_ok(format($$select public.set_budget_limit(%L, null, '2026-11-01', 200000)$$, tests.id('ha')), 'після архівації можна задати новий');
select is((select count(*) from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id is null), 1::bigint,
  'у стані лише активний бюджет');

-- ---------- member: теж керує бюджетами (рішення фази 4) ----------
select tests.login_as(tests.id('a_member'));
select is((select count(*) from public.budgets where household_id = tests.id('ha') and deleted_at is null), 3::bigint, 'member бачить бюджети');
select is((select spent_minor from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id is null), 128000::bigint,
  'member: витрачене за видимими йому транзакціями (без особистої owner''а)');
select lives_ok(format($$select public.set_budget_limit(%L, %L, '2026-11-01', 50000)$$, tests.id('ha'),
  (select id from public.categories where household_id = tests.id('ha') and name = 'Таксі')), 'member створює бюджет');
select is((select warn_pct from public.set_budget_limit(tests.id('ha'), tests.id('ha_food_root'), '2026-12-01', 90000, 90::smallint)), 90::smallint,
  'member змінює ліміт і поріг');
select is((select amount_minor from public.budget_status(tests.id('ha'), '2026-12-01', '2027-01-01') where budget_id = tests.id('b_food')), 90000::bigint,
  '… грудневий ліміт від member');
select is(tests.affected(format($$update public.budgets set deleted_at = now() where id = %L$$, tests.id('b_food'))), 1::bigint, 'member архівує бюджет');
select throws_ok($$delete from public.budgets$$, '42501', null, 'жорстке видалення бюджетів заборонене (лише архів)');

-- ---------- чужий користувач / anon ----------
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.budgets where household_id = tests.id('ha')), 0::bigint, 'B не бачить бюджети A');
select is((select count(*) from public.budget_limits where household_id = tests.id('ha')), 0::bigint, 'B не бачить ліміти A');
select is((select count(*) from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01')), 0::bigint, 'B: стан бюджетів A порожній');
select throws_ok(format($$select public.set_budget_limit(%L, null, '2027-03-01', 1)$$, tests.id('ha')), '42501', null, 'B не створює бюджет в A');
select is(tests.affected(format($$update public.budgets set warn_pct = 1 where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B не змінює бюджети A');
select is(tests.affected(format($$update public.budget_limits set amount_minor = 1 where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B не змінює ліміти A');
select is(tests.affected(format($$delete from public.budget_limits where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B не видаляє ліміти A');
select tests.login_anon();
select throws_ok($$select count(*) from public.budgets$$, '42501', null, 'anon не читає бюджети');
select throws_ok($$select count(*) from public.budget_limits$$, '42501', null, 'anon не читає ліміти');

-- ---------- системні категорії: перейменовує й архівує лише owner ----------
select tests.login_as(tests.id('a_member'));
select is(tests.affected(format($$update public.categories set name = 'Їдло' where id = %L$$, tests.id('ha_food_root'))), 0::bigint,
  'member не перейменовує системну категорію');
select is(tests.affected(format($$update public.categories set deleted_at = now() where id = %L$$, tests.id('ha_food_root'))), 0::bigint,
  'member не архівує системну категорію');
select is(tests.affected(format($$update public.categories set deleted_at = now() where id = %L$$, tests.id('ha_food'))), 0::bigint,
  'member не архівує системну підкатегорію');
insert into public.categories (household_id, parent_id, name) values (tests.id('ha'), tests.id('ha_food_root'), 'Кава');
select is(tests.affected(format($$update public.categories set name = 'Кава й чай' where household_id = %L and name = 'Кава'$$, tests.id('ha'))), 1::bigint,
  'member перейменовує кастомну');
select is(tests.affected(format($$update public.categories set deleted_at = now() where household_id = %L and name = 'Кава й чай'$$, tests.id('ha'))), 1::bigint,
  'member архівує кастомну');
select tests.login_as(tests.id('a_owner'));
select is(tests.affected(format($$update public.categories set name = 'Харчування' where id = %L$$, tests.id('ha_food_root'))), 1::bigint,
  'owner перейменовує системну категорію');
select is(tests.affected(format($$update public.categories set deleted_at = now() where household_id = %L and name = 'Освіта'$$, tests.id('ha'))), 1::bigint,
  'owner архівує системну категорію');
select tests.logout();

select * from finish();
rollback;
