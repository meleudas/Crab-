-- Фаза 2: create/update/delete/undo транзакцій через RPC, FX-підстановка, зведення за період.
begin;
\ir _helpers.psql
select no_plan();

select tests.login_as(tests.id('a_owner'));
insert into public.accounts (household_id, name, type, currency) values (tests.id('ha'), 'USD', 'card', 'USD');
select tests.remember('ha_usd', (select id from public.accounts where household_id = tests.id('ha') and name = 'USD'));
select tests.remember('ha_salary', (select id from public.categories where household_id = tests.id('ha') and name = 'Зарплата'));

-- ---------- create_transaction ----------
select tests.remember('t1', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 6550,
  '2026-11-23T23:30:00Z', p_category_id => tests.id('ha_food'), p_merchant => '  Сільпо ', p_note => '')));
select is((select local_date from public.transactions where id = tests.id('t1')), '2026-11-24'::date, 'local_date у таймзоні household');
select is((select base_amount_minor from public.transactions where id = tests.id('t1')), 6550::bigint, 'base_amount для базової валюти');
select is((select merchant from public.transactions where id = tests.id('t1')), 'Сільпо', 'merchant обрізається');
select ok((select note is null from public.transactions where id = tests.id('t1')), 'порожня нотатка → null');
select is((select user_id from public.transactions where id = tests.id('t1')), tests.id('a_owner'), 'автор — поточний користувач');
select is((select currency::text from public.transactions where id = tests.id('t1')), 'UAH', 'валюта з рахунку');

-- ідемпотентність: повтор повертає ту саму транзакцію
select tests.remember('t_tg', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 100,
  p_source => 'telegram_text', p_idempotency_key => 'tg:1')));
select is((select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 100,
  p_source => 'telegram_text', p_idempotency_key => 'tg:1')), tests.id('t_tg'), 'повторна доставка повертає ту саму транзакцію');
select is((select count(*) from public.transactions where idempotency_key = 'tg:1'), 1::bigint, 'дубль не створено');

-- FX: без курсу — помилка з підказкою; з курсом НБУ — підставляється
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 1000, '2026-11-24T10:00:00Z')$$, tests.id('ha'), tests.id('ha_usd')),
  'P0002', null, 'USD без курсу → помилка «немає курсу»');
select tests.as_service_role();
insert into public.fx_rates (base_currency, quote_currency, rate, rate_date, source) values ('USD', 'UAH', 41.2345, '2026-11-21', 'nbu');
select tests.login_as(tests.id('a_owner'));
select tests.remember('t_usd', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_usd'), 'expense', 1000, '2026-11-24T10:00:00Z')));
select is((select base_amount_minor from public.transactions where id = tests.id('t_usd')), 41234::bigint, '10 $ × 41.2345 = 412,34 грн (half-even)');
select is((select fx_rate_source::text || ' ' || fx_rate_date from public.transactions where id = tests.id('t_usd')), 'nbu 2026-11-21',
  'найближчий попередній курс НБУ (вихідні)');
-- ручний курс household на дату має пріоритет
insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source) values (tests.id('ha'), 'USD', 'UAH', 40, '2026-11-24', 'manual');
select is((select base_amount_minor from public.create_transaction(tests.id('ha'), tests.id('ha_usd'), 'expense', 1000, '2026-11-24T10:00:00Z')),
  40000::bigint, 'ручний курс household має пріоритет над НБУ');
-- курс, переданий явно (override на транзакцію)
select is((select base_amount_minor from public.create_transaction(tests.id('ha'), tests.id('ha_usd'), 'expense', 1001, '2026-11-24T10:00:00Z', p_fx_rate => 0.5)),
  500::bigint, 'явний курс: 10,01 $ × 0.5 = 5,005 → 5,00 грн (half-even)');
select is(private.round_half_even(2.5), 2::bigint, 'round_half_even(2.5) = 2');
select is(private.round_half_even(3.5), 4::bigint, 'round_half_even(3.5) = 4');
select is(private.round_half_even(-2.5), -2::bigint, 'round_half_even(-2.5) = -2');
select is(private.round_half_even(2.51), 3::bigint, 'round_half_even(2.51) = 3');

-- помилки
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 0)$$, tests.id('ha'), tests.id('ha_card')), '23514', null, 'нульова сума');
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 100, p_category_id => %L)$$, tests.id('ha'), tests.id('ha_card'), tests.id('ha_salary')),
  '23514', null, 'категорія доходу для витрати');
insert into public.accounts (household_id, name, type, currency)
  values (tests.id('ha'), 'Порожній архів', 'cash', 'UAH');
select tests.remember('ha_empty', (select id::text from public.accounts where name = 'Порожній архів' and household_id = tests.id('ha')));
update public.accounts set deleted_at = now() where id = tests.id('ha_empty');
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 100)$$, tests.id('ha'), tests.id('ha_empty')), 'P0002', null, 'архівний рахунок');

-- ---------- update_transaction ----------
select is((select amount_minor from public.update_transaction(tests.id('t1'), '{"amount_minor": 7000, "note": "правка"}')), 7000::bigint, 'зміна суми');
select is((select base_amount_minor from public.transactions where id = tests.id('t1')), 7000::bigint, 'base_amount перераховано');
select is((select local_date from public.update_transaction(tests.id('t1'), '{"occurred_at": "2026-11-01T21:30:00Z"}')), '2026-11-01'::date,
  'local_date перераховано з нового occurred_at');
select ok((select category_id is null from public.update_transaction(tests.id('t1'), '{"category_id": null}')), 'null очищає категорію');
select throws_ok(format($$select public.update_transaction(%L, '{"account_id": "%s"}')$$, tests.id('t1'), tests.id('ha_usd')),
  'P0002', null, 'переніс на USD-рахунок без курсу на дату → помилка');
select is((select base_amount_minor from public.update_transaction(tests.id('t1'), format('{"account_id": "%s", "fx_rate": 41}', tests.id('ha_usd'))::jsonb)),
  287000::bigint, 'переніс на USD-рахунок з явним курсом: 70,00 $ × 41');
select is((select currency::text || ' ' || fx_rate_source from public.transactions where id = tests.id('t1')), 'USD manual', 'валюта й джерело курсу оновлені');
select is((select base_amount_minor from public.update_transaction(tests.id('t1'), format('{"account_id": "%s"}', tests.id('ha_card'))::jsonb)),
  7000::bigint, 'назад на UAH-рахунок: FX-знімок прибрано');
select ok((select fx_rate is null from public.transactions where id = tests.id('t1')), 'fx_rate очищено');
select throws_ok(format($$select public.update_transaction(%L, '{"household_id": "%s"}')$$, tests.id('t1'), tests.id('hb')), '42501', null,
  'household_id не оновлюється');
select throws_ok(format($$select public.update_transaction(%L, '{"user_id": "%s"}')$$, tests.id('t1'), tests.id('b_owner')), '42501', null,
  'user_id не оновлюється');

-- ---------- delete + undo ----------
select ok((select deleted_at is not null from public.delete_transaction(tests.id('t1'))), 'soft delete');
select throws_ok(format($$select public.delete_transaction(%L)$$, tests.id('t1')), 'P0002', null, 'повторне видалення → не знайдено');
select ok((select deleted_at is null from public.undo_transaction(tests.id('t1'))), 'undo видалення відновлює транзакцію');
select is((select amount_minor from public.update_transaction(tests.id('t1'), '{"amount_minor": 9999}')), 9999::bigint, 'ще одна правка');
select is((select amount_minor from public.undo_transaction(tests.id('t1'))), 7000::bigint, 'undo правки повертає попередні значення');
select tests.remember('t_new', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 4242)));
select ok((select deleted_at is not null from public.undo_last_action(tests.id('ha'))), 'undo_last_action скасовує створення');
select is((select count(*) from public.transactions where id = tests.id('t_new') and deleted_at is null), 0::bigint, 'створена транзакція прихована');

-- вікно undo
select tests.remember('t_old', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 100)));
select tests.logout();
update public.audit_log set created_at = now() - interval '16 minutes' where entity_id = tests.id('t_old');
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.undo_transaction(%L)$$, tests.id('t_old')), 'P0002', null, 'undo після вікна (15 хв) недоступний');
select tests.logout();
update public.audit_log set created_at = now() - interval '10 minutes' where entity_id = tests.id('t_old');
select tests.login_as(tests.id('a_owner'));
select lives_ok(format($$select public.undo_transaction(%L)$$, tests.id('t_old')), 'undo через 10 хв ще доступний (SPEC: мінімум 10 хв)');

-- чужа дія: member не може скасувати дію owner'а, і навпаки
select tests.remember('t_owner', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 300)));
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.undo_transaction(%L)$$, tests.id('t_owner')), 'P0002', null, 'member не скасовує дію owner''а');
select is((select amount_minor from public.update_transaction(tests.id('t_owner'), '{"amount_minor": 301}')), 301::bigint, 'member правит спільну транзакцію');
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.undo_transaction(%L)$$, tests.id('t_owner')), '40001', null, 'owner не скасовує свою дію поверх правки member''а (конфлікт)');
select tests.login_as(tests.id('a_member'));
select is((select amount_minor from public.undo_transaction(tests.id('t_owner'))), 300::bigint, 'member скасовує свою правку');
-- конфлікт: після моєї дії хтось змінив транзакцію
select tests.remember('t_m', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 500)));
select tests.login_as(tests.id('a_owner'));
select lives_ok(format($$select public.update_transaction(%L, '{"note": "owner edit"}')$$, tests.id('t_m')), 'owner править транзакцію member''а');
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.undo_transaction(%L)$$, tests.id('t_m')), '40001', null, 'undo конфліктує з пізнішою зміною іншого учасника');

-- member і особисті транзакції owner'а
select tests.logout();
select tests.remember('t_personal', (select id::text from public.transactions where note = 'особисте owner'));
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.update_transaction(%L, '{"amount_minor": 1}')$$, tests.id('t_personal')), 'P0002', null,
  'member не бачить і не править особисту транзакцію owner''а');
select throws_ok(format($$select public.delete_transaction(%L)$$, tests.id('t_personal')), 'P0002', null, 'і не видаляє її');

-- ---------- Чужий користувач ----------
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 100)$$, tests.id('ha'), tests.id('ha_card')), 'P0002', null,
  'B: create_transaction в A → household не знайдено');
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 100)$$, tests.id('hb'), tests.id('ha_card')), 'P0002', null,
  'B: create_transaction у B з рахунком A → рахунок не знайдено');
select throws_ok(format($$select public.update_transaction(%L, '{"amount_minor": 1}')$$, tests.id('t_owner')), 'P0002', null, 'B: update_transaction A');
select throws_ok(format($$select public.delete_transaction(%L)$$, tests.id('t_owner')), 'P0002', null, 'B: delete_transaction A');
select throws_ok(format($$select public.undo_transaction(%L)$$, tests.id('t_owner')), 'P0002', null, 'B: undo_transaction A');
select throws_ok(format($$select public.undo_last_action(%L)$$, tests.id('ha')), 'P0002', null, 'B: undo_last_action A');
select is((select count(*) from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01')), 0::bigint, 'B: period_summary A порожній');
select tests.login_anon();
select throws_ok(format($$select public.create_transaction(%L, %L, 'expense', 100)$$, tests.id('ha'), tests.id('ha_card')), '42501', null, 'anon: create_transaction');

-- ---------- period_summary ----------
select tests.login_as(tests.id('a_owner'));
select is((select sum(total_minor) from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01') where type = 'expense'),
  (select sum(base_amount_minor) from public.transactions where household_id = tests.id('ha') and type = 'expense' and deleted_at is null
     and local_date >= '2026-11-01' and local_date < '2026-12-01')::numeric,
  'зведення = сума транзакцій до копійки');
select is((select total_minor from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01') where category_id = tests.id('ha_food')),
  125000::bigint, 'витрати по категорії «Продукти»');
select is((select sum(total_minor) from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01', p_is_shared => false)),
  (5000 + 3000)::numeric, 'фільтр «особисті» (owner бачить обидві)');
select tests.login_as(tests.id('a_member'));
select is((select sum(total_minor) from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01', p_is_shared => false)),
  3000::numeric, 'member у зведенні бачить лише свої особисті');
select is((select sum(tx_count) from public.period_summary(tests.id('ha'), '2026-11-01', '2026-12-01')),
  (select count(*) from public.transactions where household_id = tests.id('ha') and deleted_at is null
     and local_date >= '2026-11-01' and local_date < '2026-12-01')::numeric,
  'зведення рахує лише видимі транзакції; переказ (20 000) у нього не входить');

select * from finish();
rollback;
