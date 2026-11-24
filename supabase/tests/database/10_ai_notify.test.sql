-- Фаза 5: AI-парсер і бот — персональні правила категорій, журнал викликів AI, черга перевірок
-- бюджетів (тригер → jobs → бот), дедуплікація push-алертів і їх перемикач.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- правила категорій (навчання на виправленнях, лише свої) ----------
select tests.login_as(tests.id('a_member'));
select tests.remember('rule', (select id::text from public.learn_merchant_rule(tests.id('ha'), '  Кава ', tests.id('ha_food'))));
select is((select pattern from public.merchant_rules where id = tests.id('rule')), 'кава', 'шаблон нормалізовано (lower + trim)');
select is((select id::text from public.learn_merchant_rule(tests.id('ha'), 'кава', tests.id('ha_food'))), tests.val('rule'),
  'повторне виправлення оновлює те саме правило');
select public.touch_merchant_rule(tests.id('rule'));
select is((select hits from public.merchant_rules where id = tests.id('rule')), 1, 'touch рахує спрацювання');
select throws_ok(format($$select public.learn_merchant_rule(%L, 'x1', %L)$$, tests.id('ha'), gen_random_uuid()), 'P0002', null,
  'неіснуюча категорія → не знайдено');
select throws_ok(format($$insert into public.merchant_rules (household_id, pattern, category_id) values (%L, 'ab', %L)$$,
  tests.id('hb'), tests.id('ha_food')), null, null, 'правило в чужому household заборонено');
select throws_ok(format($$update public.merchant_rules set user_id = %L where id = %L$$, tests.id('a_owner'), tests.id('rule')), '42501', null,
  'власника правила не змінити');

select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.merchant_rules), 0::bigint, 'owner не бачить правил member''а (навчання персональне)');
select is(tests.affected(format($$delete from public.merchant_rules where id = %L$$, tests.id('rule'))), 0::bigint,
  'owner не видаляє правил member''а');
select lives_ok(format($$select public.learn_merchant_rule(%L, 'кава', %L)$$, tests.id('ha'), tests.id('ha_food')),
  'той самий шаблон у owner — окреме правило');
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.merchant_rules), 0::bigint, 'чужий household не бачить правил');
select tests.login_anon();
select throws_ok($$select count(*) from public.merchant_rules$$, '42501', null, 'anon не читає правила');
select tests.login_as(tests.id('a_member'));
select is(tests.affected(format($$delete from public.merchant_rules where id = %L$$, tests.id('rule'))), 1::bigint,
  'member видаляє своє правило');

-- ---------- журнал викликів AI ----------
insert into public.llm_calls (household_id, purpose, provider, model, prompt_version, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'parse_entry', 'openai', 'gpt-4o-mini', 'entry-v1', 'ok', 0.0002, 800);
select tests.remember('call', (select id::text from public.llm_calls order by id desc limit 1));
select is(tests.affected(format($$update public.llm_calls set accepted = true, corrected = false where id = %s$$, tests.val('call'))), 1::bigint,
  'автор позначає результат (прийнято/виправлено)');
select throws_ok(format($$update public.llm_calls set cost_usd = 0 where id = %s$$, tests.val('call')), '42501', null,
  'вартість виклику не переписати');
select throws_ok(format($$insert into public.llm_calls (household_id, purpose, provider, model, status) values (%L, 'parse_entry', 'openai', 'm', 'ok')$$,
  tests.id('hb')), '42501', null, 'журнал у чужому household заборонено');
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.llm_calls), 0::bigint, 'owner не бачить викликів member''а');

-- ---------- джерело «голос у Telegram» ----------
select tests.login_as(tests.id('a_member'));
select lives_ok(format($$select public.create_transaction(%L, %L, 'expense', 100, now(), p_source => 'telegram_voice')$$,
  tests.id('ha'), tests.id('ha_card')), 'транзакція з джерелом telegram_voice');

-- ---------- черга перевірок бюджетів ----------
select tests.logout();
delete from private.jobs;
select tests.login_as(tests.id('a_member'));
select tests.remember('tx1', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 6500, '2026-11-24T10:00:00Z')));
select public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 1500, '2026-11-24T11:00:00Z');
select public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'income', 99900, '2026-11-24T11:00:00Z');
select tests.logout();
select is((select count(*) from private.jobs), 1::bigint, 'дві витрати за день → одна задача (дедуплікація), дохід не ставить задач');
select is((select dedupe_key from private.jobs), 'budget_check:' || tests.val('ha') || ':2026-11-24', 'ключ — household + день');
select tests.login_as(tests.id('a_member'));
select public.update_transaction(tests.id('tx1'), '{"note": "кава"}');
select tests.as_service_role();
select is((select count(*) from public.bot_claim_jobs('budget_check', 10)), 1::bigint, 'бот бере задачу');
select is((select count(*) from public.bot_claim_jobs('budget_check', 10)), 0::bigint, 'задача в роботі не видається вдруге');
select tests.logout();
select is((select status from private.jobs), 'running', 'зміна нотатки не ставить нової задачі');
select tests.remember('job1', (select id::text from private.jobs));
select tests.login_as(tests.id('a_member'));
select public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 700, '2026-11-24T12:00:00Z');
select tests.logout();
select is((select count(*) from private.jobs where status = 'pending'), 1::bigint, 'нова витрата під час обробки → нова задача');
select tests.as_service_role();
select public.bot_finish_job(tests.val('job1')::bigint, 'telegram down');
select tests.logout();
select is((select status from private.jobs where id = tests.val('job1')::bigint), 'done',
  'помилка, але вже є свіжа задача на той самий день → стара закривається');
select tests.as_service_role();
select tests.remember('job2', (select id::text from public.bot_claim_jobs('budget_check', 10) limit 1));
select public.bot_finish_job(tests.val('job2')::bigint, 'timeout');
select tests.logout();
select is((select status from private.jobs where id = tests.val('job2')::bigint), 'pending', 'помилка → повтор пізніше');
select ok((select available_at > now() from private.jobs where id = tests.val('job2')::bigint), 'повтор із затримкою');
select tests.as_service_role();
select is((select count(*) from public.bot_claim_jobs('budget_check', 10)), 0::bigint, 'до затримки не видається');
select tests.logout();

select tests.login_as(tests.id('a_member'));
select throws_ok($$select * from public.bot_claim_jobs('budget_check', 1)$$, '42501', null, 'користувач не бере задачі бота');
select throws_ok($$select public.bot_finish_job(1, null)$$, '42501', null, 'користувач не закриває задачі бота');
select throws_ok(format($$select * from public.bot_budget_recipients(%L)$$, tests.id('ha')), '42501', null, 'користувач не бачить отримувачів');
select throws_ok($$select count(*) from private.jobs$$, '42501', null, 'черга недоступна користувачам');

-- ---------- отримувачі і перемикач алертів ----------
select tests.as_service_role();
select results_eq(format($$select user_id, telegram_user_id from public.bot_budget_recipients(%L)$$, tests.id('ha')),
  format($$values (%L::uuid, 111111::bigint)$$, tests.id('a_member')), 'отримувачі — привʼязані з увімкненими алертами');
select tests.login_as(tests.id('a_member'));
select is((select notify_budget_telegram from public.my_member_settings(tests.id('ha'))), true, 'алерти увімкнені за замовчуванням');
select public.set_budget_notifications(tests.id('ha'), false);
select is((select notify_budget_telegram from public.my_member_settings(tests.id('ha'))), false, 'member вимикає алерти');
select tests.as_service_role();
select is((select count(*) from public.bot_budget_recipients(tests.id('ha'))), 0::bigint, 'вимкнені алерти → не отримувач');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.set_budget_notifications(%L, true)$$, tests.id('ha')), '42501', null, 'чужий household → заборонено');

-- ---------- дедуплікація алертів ----------
select tests.login_as(tests.id('a_owner'));
select tests.remember('budget', (select budget_id::text from public.set_budget_limit(tests.id('ha'), tests.id('ha_food'), '2026-11-01', 100000)));
select tests.login_as(tests.id('a_member'));
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'warning', '2026-11-24'), true, 'перший алерт рівня → надіслати');
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'warning', '2026-11-25'), false, 'той самий рівень у місяці → ні');
-- фаза 6: обмеження «раз на день» прибрано — перетин нового порогу надсилається одразу
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'exceeded', '2026-11-24'), true, 'інший рівень того ж дня → так (фаза 6)');
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'exceeded', '2026-11-25'), false, 'рівень уже був цього місяця → ні');
select is(public.claim_budget_alert(tests.id('budget'), '2026-12-01', 'warning', '2026-12-01'), true, 'новий місяць → знову');
select tests.login_as(tests.id('a_owner'));
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'warning', '2026-11-24'), true, 'алерти кожного користувача окремо');
select is((select count(*) from public.budget_alerts), 1::bigint, 'owner бачить лише свої алерти');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.claim_budget_alert(%L, '2026-11-01', 'warning', '2026-11-24')$$, tests.id('budget')), 'P0002', null,
  'чужий бюджет → не знайдено');

-- ---------- розклад ----------
select tests.logout();
select lives_ok($$select private.kick_notifier()$$, 'без секретів у Vault kick_notifier тихо нічого не робить');
select is((select count(*) from cron.job where jobname = 'purge-jobs'), 1::bigint, 'pg_cron чистить старі задачі');

select * from finish();
rollback;
