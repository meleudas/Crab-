-- Фаза 3: бюджети (ліміти) і права на системні категорії.
begin;
\ir _helpers.psql
select no_plan();

select tests.remember('hb_cat', (select id from public.categories where household_id = tests.id('hb') and kind = 'expense' limit 1));
select tests.login_as(tests.id('a_owner'));
select tests.remember('ha_food_root', (select id from public.categories where household_id = tests.id('ha') and name = 'Їжа'));
select tests.remember('ha_salary', (select id from public.categories where household_id = tests.id('ha') and name = 'Зарплата'));

-- ---------- створення ----------
insert into public.budgets (household_id, category_id, amount_minor) values (tests.id('ha'), null, 150000);
insert into public.budgets (household_id, category_id, amount_minor) values (tests.id('ha'), tests.id('ha_food_root'), 100000);
insert into public.budgets (household_id, category_id, amount_minor, warn_pct) values (tests.id('ha'), tests.id('ha_food'), 200000, 50);
select tests.remember('b_total', (select id from public.budgets where household_id = tests.id('ha') and category_id is null));
select tests.remember('b_food', (select id from public.budgets where category_id = tests.id('ha_food_root')));
select is((select count(*) from public.budgets where household_id = tests.id('ha')), 3::bigint, 'owner створює загальний і категорійні бюджети');
select throws_ok(format($$insert into public.budgets (household_id, category_id, amount_minor) values (%L, null, 1)$$, tests.id('ha')),
  '23505', null, 'другий активний загальний бюджет → дубль');
select throws_ok(format($$insert into public.budgets (household_id, category_id, amount_minor) values (%L, %L, 1)$$, tests.id('ha'), tests.id('ha_food')),
  '23505', null, 'другий бюджет на ту саму категорію → дубль');
select throws_ok(format($$insert into public.budgets (household_id, category_id, amount_minor) values (%L, %L, 1)$$, tests.id('ha'), tests.id('ha_salary')),
  '23514', null, 'бюджет на категорію доходів → помилка');
select throws_ok(format($$insert into public.budgets (household_id, amount_minor) values (%L, 0)$$, tests.id('ha')), '23514', null, 'ліміт > 0');
select throws_ok(format($$insert into public.budgets (household_id, category_id, amount_minor) values (%L, %L, 1)$$, tests.id('ha'), tests.id('hb_cat')),
  '23503', null, 'категорія іншого household → FK');
select throws_ok(format($$update public.budgets set category_id = %L where id = %L$$, tests.id('ha_food'), tests.id('b_total')),
  '42501', null, 'категорію бюджету не змінити (немає гранту)');

-- ---------- стан за листопад (owner бачить усі транзакції) ----------
-- Сценарій: 1250,00 «Продукти» (спільна), 50,00 особиста owner'а, 30,00 особиста member'а (без категорій).
select results_eq(format($$select spent_minor, status from public.budget_status(%L, '2026-11-01', '2026-12-01') where budget_id = %L$$, tests.id('ha'), tests.id('b_total')),
  $$values (133000::bigint, 'warning')$$, 'загальний: 1330 з 1500 → попередження (≥80%%)');
select results_eq(format($$select spent_minor, remaining_minor, used_pct, status from public.budget_status(%L, '2026-11-01', '2026-12-01') where budget_id = %L$$, tests.id('ha'), tests.id('b_food')),
  $$values (125000::bigint, -25000::bigint, 125.0, 'exceeded')$$, 'Їжа включає підкатегорії: 1250 з 1000 → перевищено');
select is((select status from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id = tests.id('ha_food')), 'warning',
  'Продукти 62,5% при порозі 50% → попередження');
select is((select spent_minor from public.budget_status(tests.id('ha'), '2026-10-01', '2026-11-01') where budget_id = tests.id('b_total')), 0::bigint,
  'жовтень: нічого не витрачено');
update public.budgets set amount_minor = 125000 where id = tests.id('b_food');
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

-- soft delete і повторне створення
update public.budgets set deleted_at = now() where id = tests.id('b_total');
select lives_ok(format($$insert into public.budgets (household_id, amount_minor) values (%L, 200000)$$, tests.id('ha')), 'після архівації можна задати новий');
select is((select count(*) from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id is null), 1::bigint,
  'у стані лише активний бюджет');

-- ---------- member ----------
select tests.login_as(tests.id('a_member'));
select is((select count(*) from public.budgets where household_id = tests.id('ha') and deleted_at is null), 3::bigint, 'member бачить бюджети');
select is((select spent_minor from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id is null), 128000::bigint,
  'member: витрачене за видимими йому транзакціями (без особистої owner''а)');
select throws_ok(format($$insert into public.budgets (household_id, category_id, amount_minor) values (%L, %L, 1)$$, tests.id('ha'),
  (select id from public.categories where household_id = tests.id('ha') and name = 'Таксі')), '42501', null, 'member не створює бюджет');
select is(tests.affected(format($$update public.budgets set amount_minor = 1 where household_id = %L$$, tests.id('ha'))), 0::bigint, 'member не змінює бюджети');
select throws_ok($$delete from public.budgets$$, '42501', null, 'жорстке видалення бюджетів заборонене (лише архів)');

-- ---------- чужий користувач / anon ----------
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.budgets where household_id = tests.id('ha')), 0::bigint, 'B не бачить бюджети A');
select is((select count(*) from public.budget_status(tests.id('ha'), '2026-11-01', '2026-12-01')), 0::bigint, 'B: стан бюджетів A порожній');
select throws_ok(format($$insert into public.budgets (household_id, amount_minor) values (%L, 1)$$, tests.id('ha')), '42501', null, 'B не створює бюджет в A');
select is(tests.affected(format($$update public.budgets set amount_minor = 1 where household_id = %L$$, tests.id('ha'))), 0::bigint, 'B не змінює бюджети A');
select tests.login_anon();
select throws_ok($$select count(*) from public.budgets$$, '42501', null, 'anon не читає бюджети');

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
