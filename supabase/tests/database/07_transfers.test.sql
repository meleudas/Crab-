-- Фаза 3: перекази через RPC: одна валюта і між валютами, баланси, net, undo, права.
begin;
\ir _helpers.psql
select no_plan();

-- Ручний підрахунок балансів сценарію:
--   Картка: 1000,00 − 1250,00 − 50,00 − 30,00 − 200,00 (переказ) = −530,00
--   Накопичувальний: 0 + 200,00 = 200,00
select tests.login_as(tests.id('a_owner'));
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_card')), -53000::bigint, 'стартовий баланс картки');
select tests.remember('expense_before', (select sum(total_minor)::text from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01') where type = 'expense'));

-- ---------- одна валюта ----------
select tests.remember('tr1', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings'), 500000,
  p_occurred_at => '2026-11-23T22:30:00Z', p_note => '  у подушку ')));
select is((select to_amount_minor from public.transfers where id = tests.id('tr1')), 500000::bigint, 'та сама валюта: to = from');
select ok((select fx_rate is null and fx_rate_source is null from public.transfers where id = tests.id('tr1')), 'без курсу');
select is((select local_date from public.transfers where id = tests.id('tr1')), '2026-11-24'::date, 'local_date у таймзоні household');
select is((select note from public.transfers where id = tests.id('tr1')), 'у подушку', 'нотатка обрізається');
select is((select user_id from public.transfers where id = tests.id('tr1')), tests.id('a_owner'), 'автор — поточний користувач');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_card')), -553000::bigint, 'картка −5000');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_savings')), 520000::bigint, 'накопичувальний +5000');
select is((select sum(total_minor)::text from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01') where type = 'expense'),
  tests.val('expense_before'), 'переказ не змінив витрати місяця');
select is((select count(*) from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01') where type = 'income'), 0::bigint, 'і не став доходом');

select throws_ok(format($$select public.create_transfer(%L, %L, %L, 100, 200)$$, tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings')),
  '22023', null, 'та сама валюта з різними сумами → помилка');
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 100)$$, tests.id('ha'), tests.id('ha_card'), tests.id('ha_card')),
  '22023', null, 'переказ на той самий рахунок → помилка');
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 0)$$, tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings')),
  '22023', null, 'нульова сума → помилка');
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 100)$$, tests.id('ha'), tests.id('ha_card'), tests.id('hb_cash')),
  'P0002', null, 'рахунок іншого household → не знайдено');

-- ідемпотентність
select tests.remember('tr_tg', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings'), 100,
  p_source => 'telegram_text', p_idempotency_key => 'tg:tr:1')));
select is((select id from public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings'), 100,
  p_source => 'telegram_text', p_idempotency_key => 'tg:tr:1')), tests.id('tr_tg'), 'повторна доставка → той самий переказ');

-- ---------- між валютами ----------
insert into public.accounts (household_id, name, type, currency) values (tests.id('ha'), 'Долари', 'cash', 'USD');
select tests.remember('ha_usd', (select id from public.accounts where household_id = tests.id('ha') and name = 'Долари'));
insert into public.accounts (household_id, name, type, currency) values (tests.id('ha'), 'Євро', 'cash', 'EUR');
select tests.remember('ha_eur', (select id from public.accounts where household_id = tests.id('ha') and name = 'Євро'));

-- куплено 100 $ за 4150 грн → курс 0.0240963855 USD за 1 UAH
select tests.remember('tr_buy', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_usd'), 415000, 10000,
  p_occurred_at => '2026-11-20T10:00:00Z')));
select is((select fx_rate::text || ' ' || fx_rate_source from public.transfers where id = tests.id('tr_buy')), '0.0240963855 manual',
  'курс із двох сум (to за 1 from)');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_usd')), 10000::bigint, 'зараховано 100 $');
-- явний курс: 100 € × 1.0375 = 103,75 $
select tests.remember('tr_rate', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_eur'), tests.id('ha_usd'), 10000,
  p_fx_rate => 1.0375, p_occurred_at => '2026-11-20T10:00:00Z')));
select is((select to_amount_minor from public.transfers where id = tests.id('tr_rate')), 10375::bigint, 'сума зарахування з явного курсу');
-- округлення half-even: 0,01 $ × 0.5 = 0,005 € → 0 → помилка; 3 × 0.5 = 1,5 → 2
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 1, p_fx_rate => 0.5)$$, tests.id('ha'), tests.id('ha_usd'), tests.id('ha_eur')),
  '22023', null, 'сума зарахування округлилась до нуля → помилка');
select is((select to_amount_minor from public.create_transfer(tests.id('ha'), tests.id('ha_usd'), tests.id('ha_eur'), 3, p_fx_rate => 0.5)), 2::bigint,
  'half-even: 1,5 цента → 2');
-- без курсу і без суми зарахування
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 1000, p_occurred_at => '2026-11-22T10:00:00Z')$$, tests.id('ha'), tests.id('ha_usd'), tests.id('ha_eur')),
  'P0002', null, 'немає курсу → fx_rate_missing');
select tests.logout();
select private.ingest_nbu_rates($$[
  {"r030":840,"rate":41.0,"cc":"USD","exchangedate":"21.11.2026"},
  {"r030":978,"rate":45.1,"cc":"EUR","exchangedate":"21.11.2026"}]$$::jsonb);
select tests.login_as(tests.id('a_owner'));
select tests.remember('tr_nbu', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_usd'), 41000,
  p_occurred_at => '2026-11-22T10:00:00Z')));
select is((select to_amount_minor::text || ' ' || fx_rate_source from public.transfers where id = tests.id('tr_nbu')), '1000 nbu',
  'курс НБУ (останній опублікований): 410 грн → 10 $');

-- ---------- update ----------
select is((select to_amount_minor from public.update_transfer(tests.id('tr1'), '{"from_amount_minor": 300000}')), 300000::bigint,
  'зміна суми: to перераховано');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_savings')), 320100::bigint,
  'баланс після редагування (200 + 3000 + 1 грн)');
select is((select to_amount_minor from public.update_transfer(tests.id('tr_buy'), '{"from_amount_minor": 830000}')), 20000::bigint,
  'ручний курс зберігається при зміні суми');
select is((select to_amount_minor::text || ' ' || fx_rate_source from public.update_transfer(tests.id('tr_buy'), '{"to_amount_minor": 19900}')),
  '19900 manual', 'нова сума зарахування → новий курс');
select throws_ok(format($$select public.update_transfer(%L, '{"user_id": "%s"}')$$, tests.id('tr1'), tests.id('a_member')),
  '42501', null, 'заборонене поле → помилка');
select throws_ok(format($$select public.update_transfer(%L, '{"to_account_id": "%s"}')$$, tests.id('tr1'), tests.id('ha_card')),
  '22023', null, 'не можна зробити переказ на той самий рахунок');

-- ---------- delete / undo ----------
select ok((select deleted_at is not null from public.delete_transfer(tests.id('tr1'))), 'soft delete');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_savings')), 20100::bigint,
  'видалений переказ не впливає на баланс');
select throws_ok(format($$select public.delete_transfer(%L)$$, tests.id('tr1')), 'P0002', null, 'повторне видалення → не знайдено');
select ok((select deleted_at is null from public.undo_transfer(tests.id('tr1'))), 'undo видалення відновлює переказ');
select is((select balance_minor from public.account_balances(tests.id('ha')) where account_id = tests.id('ha_savings')), 320100::bigint, 'баланс відновлено');
select is((select from_amount_minor from public.undo_transfer(tests.id('tr1'))), 300000::bigint, 'undo відновлення знову видаляє');
select is((select from_amount_minor from public.undo_transfer(tests.id('tr1'))), 300000::bigint, '…і знову відновлює');
select is((select to_amount_minor from public.undo_transfer(tests.id('tr_buy'))), 20000::bigint, 'undo редагування повертає попередні суми');

-- вікно undo
select tests.logout();
update public.audit_log set created_at = now() - interval '16 minutes' where entity_type = 'transfers' and entity_id = tests.id('tr_nbu');
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.undo_transfer(%L)$$, tests.id('tr_nbu')), 'P0002', null, 'після 15 хв undo недоступне');

-- ---------- member ----------
select tests.login_as(tests.id('a_member'));
select tests.remember('tr_m', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_savings'), tests.id('ha_card'), 1000)));
select is((select user_id from public.transfers where id = tests.id('tr_m')), tests.id('a_member'), 'member створює переказ');
select throws_ok(format($$select public.update_transfer(%L, '{"note": "x"}')$$, tests.id('tr1')), 'P0002', null, 'member не редагує переказ owner''а');
select throws_ok(format($$select public.delete_transfer(%L)$$, tests.id('tr1')), 'P0002', null, 'member не видаляє переказ owner''а');
select throws_ok(format($$select public.undo_transfer(%L)$$, tests.id('tr1')), 'P0002', null, 'member не скасовує дії owner''а');
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.undo_transfer(%L)$$, tests.id('tr_m')), 'P0002', null, 'owner не скасовує дію member''а');
select is((select note from public.update_transfer(tests.id('tr_m'), '{"note": "виправив owner"}')), 'виправив owner', 'owner редагує переказ member''а');
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.undo_transfer(%L)$$, tests.id('tr_m')), '40001', null, 'після правки owner''а undo member''а → конфлікт');

-- ---------- чужий користувач / anon ----------
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 100)$$, tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings')),
  'P0002', null, 'B не створює переказ в A');
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 100)$$, tests.id('hb'), tests.id('ha_card'), tests.id('hb_cash')),
  'P0002', null, 'B не переказує з рахунку A у свій');
select throws_ok(format($$select public.update_transfer(%L, '{"note": "x"}')$$, tests.id('tr1')), 'P0002', null, 'B не редагує переказ A');
select throws_ok(format($$select public.delete_transfer(%L)$$, tests.id('tr1')), 'P0002', null, 'B не видаляє переказ A');
select throws_ok(format($$select public.undo_transfer(%L)$$, tests.id('tr1')), 'P0002', null, 'B не скасовує переказ A');
select tests.login_anon();
select throws_ok(format($$select public.create_transfer(%L, %L, %L, 100)$$, tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings')),
  '42501', null, 'anon не має доступу до RPC');
select tests.logout();

select * from finish();
rollback;
