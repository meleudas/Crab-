-- Фаза 7: цілі й внески (RLS), регулярні платежі — розклад, нагадування, «Записати»/«Пропустити»,
-- автозакриття ручною оплатою, резерв бюджету, черга price_check, дайджест, налаштування сповіщень.
begin;
\ir _helpers.psql
select no_plan();

select tests.remember('today', (select private.household_today(tests.id('ha'))::text));
select tests.remember('salary', (select id::text from public.categories where name = 'Зарплата' and household_id = tests.id('ha')));

-- ---------- цілі ----------
select tests.login_as(tests.id('a_owner'));
insert into public.goals (household_id, name, target_minor, deadline, account_id, priority)
  values (tests.id('ha'), '  Подушка  ', 10000000, '2027-06-30', tests.id('ha_savings'), 1);
select tests.remember('g1', (select id::text from public.goals where household_id = tests.id('ha')));
select throws_ok(format($$insert into public.goals (household_id, name, target_minor) values (%L, 'X', 0)$$, tests.id('ha')),
  '23514', null, 'сума цілі > 0');
select throws_ok(format($$insert into public.goals (household_id, name, target_minor) values (%L, 'X', 100)$$, tests.id('hb')),
  '42501', null, 'ціль у чужому household заборонена');

select tests.login_as(tests.id('a_member'));
select is((select count(*) from public.goals), 1::bigint, 'member бачить спільну ціль');
insert into public.goals (household_id, name, target_minor, is_shared) values (tests.id('ha'), 'Мій ноутбук', 6000000, false);
select tests.remember('g2', (select id::text from public.goals where name = 'Мій ноутбук'));
insert into public.goal_contributions (household_id, goal_id, amount_minor, local_date)
  values (tests.id('ha'), tests.id('g1'), 500000, '2026-11-01');
insert into public.goal_contributions (household_id, goal_id, amount_minor, local_date, note)
  values (tests.id('ha'), tests.id('g1'), -100000, '2026-11-10', 'зняття');
select throws_ok(format($$insert into public.goal_contributions (household_id, goal_id, amount_minor, local_date) values (%L, %L, 0, '2026-11-10')$$,
  tests.id('ha'), tests.id('g1')), '23514', null, 'нульовий внесок заборонено');
select results_eq(format($$select name, saved_minor, contributions, last_contribution_on from public.list_goals(%L) where id = %L$$, tests.id('ha'), tests.id('g1')),
  $$values ('Подушка'::text, 400000::bigint, 2, '2026-11-10'::date)$$, 'накопичено = сума внесків мінус зняття');
select is(tests.affected(format($$update public.goals set target_minor = 1 where id = %L$$, tests.id('g1'))), 0::bigint,
  'member не змінює спільну ціль owner''а');

select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.goals where id = tests.id('g2')), 1::bigint, 'owner бачить особисту ціль member''а');
select is(tests.affected(format($$update public.goals set name = 'X' where id = %L$$, tests.id('g2'))), 0::bigint,
  'і не змінює її');
select throws_ok(format($$insert into public.goal_contributions (household_id, goal_id, amount_minor, local_date) values (%L, %L, 100, '2026-11-10')$$,
  tests.id('ha'), tests.id('g2')), '42501', null, 'в особисту ціль вносить лише автор');
select is(tests.affected(format($$delete from public.goal_contributions where goal_id = %L$$, tests.id('g1'))), 0::bigint,
  'чужі внески не видалити');
update public.goals set archived_at = now() where id = tests.id('g1');
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$insert into public.goal_contributions (household_id, goal_id, amount_minor, local_date) values (%L, %L, 100, '2026-11-10')$$,
  tests.id('ha'), tests.id('g1')), '42501', null, 'в архівну ціль не вносять');
select is(tests.affected(format($$delete from public.goal_contributions where goal_id = %L and amount_minor < 0$$, tests.id('g1'))), 1::bigint,
  'автор видаляє свій внесок');

select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.goals), 0::bigint, 'чужий household не бачить цілей');
select is((select count(*) from public.goal_contributions), 0::bigint, 'і внесків');
select tests.login_anon();
select throws_ok($$select count(*) from public.goals$$, '42501', null, 'anon не читає цілі');

-- ---------- регулярні платежі: розклад ----------
select tests.login_as(tests.id('a_member'));
insert into public.recurring_payments (household_id, name, amount_minor, account_id, category_id, frequency, anchor_date)
  values (tests.id('ha'), 'Оренда', 1500000, tests.id('ha_card'), tests.id('ha_food'), 'monthly', tests.val('today')::date - 40);
select tests.remember('rent', (select id::text from public.recurring_payments where name = 'Оренда'));
select ok((select next_due >= tests.val('today')::date and next_seq >= 1 from public.recurring_payments where id = tests.id('rent')),
  'минула дата початку → наступна дата не раніше сьогодні (без «боргу» нагадувань)');
select is((select next_due from public.recurring_payments where id = tests.id('rent')),
  (select private.recurring_date(tests.val('today')::date - 40, 'monthly', 1::smallint, 2)), 'місяць від anchor');
select is((select currency::text from public.recurring_payments where id = tests.id('rent')), 'UAH', 'валюта — з рахунку');
select is(private.recurring_date('2026-01-31', 'monthly', 1::smallint, 1), '2026-02-28'::date, '31 січня → 28 лютого');
select is(private.recurring_date('2026-01-31', 'monthly', 1::smallint, 2), '2026-03-31'::date, '→ 31 березня');
select is(private.recurring_date('2026-01-05', 'weekly', 2::smallint, 3), '2026-02-16'::date, 'кожні 2 тижні');
select throws_ok(format($$insert into public.recurring_payments (household_id, name, amount_minor, account_id, category_id, anchor_date)
  values (%L, 'X', 100, %L, %L, %L)$$, tests.id('ha'), tests.id('ha_card'), tests.id('salary'), tests.val('today')),
  '22023', null, 'категорія доходу для витрати заборонена');
select throws_ok(format($$update public.recurring_payments set next_seq = 0 where id = %L$$, tests.id('rent')), '42501', null,
  'розклад (next_seq) змінює лише система');

-- сьогоднішній платіж → випадок і нагадування
insert into public.recurring_payments (household_id, name, amount_minor, account_id, category_id, frequency, anchor_date, merchant)
  values (tests.id('ha'), 'Інтернет', 25000, tests.id('ha_card'), tests.id('ha_food'), 'monthly', tests.val('today')::date, 'Kyivstar');
select tests.remember('net', (select id::text from public.recurring_payments where name = 'Інтернет'));
select throws_ok($$select private.schedule_recurring()$$, '42501', null, 'користувач не запускає планувальник');

select tests.logout();
delete from private.jobs;
select is(private.schedule_recurring(), 1, 'настала дата — один випадок');
select is(private.schedule_recurring(), 0, 'повторний запуск нічого не дублює');
select is((select count(*) from private.jobs where kind = 'recurring_due'), 1::bigint, 'задача нагадування');
select tests.remember('occ1', (select id::text from public.recurring_occurrences where payment_id = tests.id('net')));
select is((select payload ->> 'occurrence_id' from private.jobs where kind = 'recurring_due'), tests.val('occ1'), 'у задачі — випадок');
select is((select next_due from public.recurring_payments where id = tests.id('net')),
  (select private.recurring_date(tests.val('today')::date, 'monthly', 1::smallint, 1)), 'наступна дата — через місяць');

select tests.as_service_role();
select results_eq(format($$select user_id, telegram_user_id, name, amount_minor from public.bot_recurring_reminder(%L)$$, tests.id('occ1')),
  format($$values (%L::uuid, 111111::bigint, 'Інтернет'::text, 25000::bigint)$$, tests.val('a_member')), 'нагадування — автору з Telegram');

-- ---------- резерв бюджету ----------
select tests.login_as(tests.id('a_member'));
select results_eq(format($$select occurrence_id is not null, amount_minor, base_amount_minor from public.recurring_commitments(%L, %L, %L) where payment_id = %L order by due_date$$,
    tests.id('ha'), tests.val('today'), (tests.val('today')::date + 32)::text, tests.id('net')),
  $$values (true, 25000::bigint, 25000::bigint), (false, 25000::bigint, 25000::bigint)$$,
  'резерв: незакритий випадок + наступна дата в періоді');
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.recurring_commitments(tests.id('ha'), tests.val('today')::date, tests.val('today')::date + 40)), 0::bigint,
  'чужий household не бачить резерву');
select is((select count(*) from public.recurring_payments), 0::bigint, 'і платежів');
select throws_ok(format($$select public.record_recurring_occurrence(%L)$$, tests.id('occ1')), 'P0002', null, 'чужий випадок не записати');

-- ---------- «Записати» / «Пропустити» ----------
select tests.login_as(tests.id('a_member'));
select tests.remember('tx1', (select id::text from public.record_recurring_occurrence(tests.id('occ1'))));
select results_eq(format($$select amount_minor, source::text, category_id, merchant, local_date from public.transactions where id = %L$$, tests.id('tx1')),
  format($$values (25000::bigint, 'recurring'::text, %L::uuid, 'Kyivstar'::text, %L::date)$$, tests.val('ha_food'), tests.val('today')),
  'транзакція з очікуваною сумою на дату платежу');
select is((select status from public.recurring_occurrences where id = tests.id('occ1')), 'recorded', 'випадок записано');
select is((select id::text from public.record_recurring_occurrence(tests.id('occ1'))), tests.val('tx1'), 'повторне «Записати» — та сама транзакція');
select throws_ok(format($$select public.skip_recurring_occurrence(%L)$$, tests.id('occ1')), '55000', null, 'записаний не пропустити');
select is((select count(*) from public.recurring_commitments(tests.id('ha'), tests.val('today')::date, tests.val('today')::date + 1) where payment_id = tests.id('net')),
  0::bigint, 'записаний випадок більше не резервує бюджет');

-- пропуск: окремий випадок оренди (як після планувальника)
select tests.logout();
insert into public.recurring_occurrences (household_id, payment_id, seq, due_date, amount_minor, currency)
  values (tests.id('ha'), tests.id('rent'), 0, tests.val('today')::date - 40, 1500000, 'UAH');
select tests.remember('occ2', (select id::text from public.recurring_occurrences where payment_id = tests.id('rent')));
select tests.login_as(tests.id('a_owner'));
select lives_ok(format($$select public.skip_recurring_occurrence(%L)$$, tests.id('occ2')), 'owner пропускає спільний платіж');
select results_eq(format($$select status, resolved_by from public.recurring_occurrences where id = %L$$, tests.id('occ2')),
  format($$values ('skipped'::text, %L::uuid)$$, tests.val('a_owner')), 'пропущено, хто — записано');
select throws_ok(format($$select public.record_recurring_occurrence(%L)$$, tests.id('occ2')), '55000', null, 'пропущений не записати');

-- ---------- автозакриття ручною оплатою ----------
select tests.login_as(tests.id('a_member'));
insert into public.recurring_payments (household_id, name, amount_minor, account_id, frequency, anchor_date, merchant)
  values (tests.id('ha'), 'Netflix', 29900, tests.id('ha_card'), 'monthly', tests.val('today')::date + 3, 'Netflix');
select tests.remember('nf', (select id::text from public.recurring_payments where name = 'Netflix'));
insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, local_date, merchant)
  values (tests.id('ha'), tests.id('ha_card'), 'expense', 34900, now(), tests.val('today')::date, ' netflix ');
select results_eq(format($$select status, due_date, amount_minor from public.recurring_occurrences where payment_id = %L$$, tests.id('nf')),
  format($$values ('recorded'::text, %L::date, 29900::bigint)$$, (tests.val('today')::date + 3)::text),
  'оплата раніше дати (той самий merchant) закриває найближчий платіж');
select is((select next_seq from public.recurring_payments where id = tests.id('nf')), 1, 'розклад іде далі');
select is((select count(*) from public.recurring_commitments(tests.id('ha'), tests.val('today')::date, tests.val('today')::date + 10) where payment_id = tests.id('nf')),
  0::bigint, 'оплачене не резервується');

-- ---------- черга price_check ----------
select tests.logout();
select is((select count(*) from private.jobs where kind = 'price_check'), 1::bigint, 'витрата з merchant → перевірка цін (одна на день)');

select tests.login_as(tests.id('a_member'));
select is(public.claim_price_alert((select id from public.transactions where merchant = ' netflix ')), true, 'нова зміна ціни');
select is(public.claim_price_alert((select id from public.transactions where merchant = ' netflix ')), false, 'вдруге — ні');

-- ---------- дайджест ----------
select tests.logout();
select is(private.enqueue_weekly_digests('2026-11-28 19:30+02'), 0, 'субота — без дайджесту');
select is(private.enqueue_weekly_digests('2026-11-29 18:30+02'), 0, 'неділя до 19:00 — ще ні');
select is(private.enqueue_weekly_digests('2026-11-29 19:30+02'), 1, 'неділя ввечері — дайджест (лише household з Telegram)');
select is((select dedupe_key from private.jobs where kind = 'weekly_digest'), 'weekly_digest:' || tests.val('ha') || ':2026-11-23',
  'ключ — household + понеділок тижня');
update private.jobs set status = 'done' where kind = 'weekly_digest';
select is(private.enqueue_weekly_digests('2026-11-29 20:30+02'), 0, 'раз на тиждень, навіть після виконання');

-- ---------- налаштування ----------
select tests.login_as(tests.id('a_member'));
select results_eq(format($$select notify_budget_telegram, notify_recurring_telegram, notify_digest_telegram from public.my_member_settings(%L)$$, tests.id('ha')),
  $$values (true, true, true)$$, 'усе увімкнено за замовчуванням');
select public.set_notification_prefs(tests.id('ha'), p_digest => false);
select results_eq(format($$select notify_budget_telegram, notify_recurring_telegram, notify_digest_telegram from public.my_member_settings(%L)$$, tests.id('ha')),
  $$values (true, true, false)$$, 'вимкнено лише дайджест');
select throws_ok(format($$select public.set_notification_prefs(%L, true)$$, tests.id('hb')), '42501', null, 'чужий household');
select tests.logout();
select is(private.enqueue_weekly_digests('2026-12-06 19:30+02'), 0, 'дайджест вимкнено → задачі немає');
select tests.as_service_role();
select is((select count(*) from public.bot_digest_recipients(tests.id('ha'))), 0::bigint, 'і отримувачів');
select tests.login_as(tests.id('a_member'));
select public.set_notification_prefs(tests.id('ha'), p_recurring => false);
select tests.as_service_role();
select is((select count(*) from public.bot_recurring_reminder(tests.id('occ1'))), 0::bigint, 'закритий випадок / вимкнені нагадування — нікому');
select tests.login_as(tests.id('a_member'));
select throws_ok($$select * from public.bot_digest_recipients(gen_random_uuid())$$, '42501', null, 'користувач не бачить отримувачів');
select throws_ok($$select * from public.bot_run_schedules()$$, '42501', null, 'і не запускає розклад');
select tests.as_service_role();
select lives_ok($$select * from public.bot_run_schedules()$$, 'бот запускає розклад (без pg_cron)');

select * from finish();
rollback;
