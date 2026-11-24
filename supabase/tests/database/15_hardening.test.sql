-- Фаза 10: ліміти частоти на household, алерти витрат на AI власнику, приватний бакет бекапів,
-- службові функції здоровʼя (лише service_role).
begin;
\ir _helpers.psql
select no_plan();

-- ---------- ліміти частоти ----------
select tests.login_as(tests.id('a_member'));
select is((select allowed from public.consume_rate_limit(tests.id('ha'), 'bot')), true, 'перша подія в межах ліміту');
select is((select max_hits from public.consume_rate_limit(tests.id('ha'), 'bot')), 60, 'bot: 60 за вікно (як RATE_LIMITS)');
select is((select max_hits from public.consume_rate_limit(tests.id('ha'), 'ai')), 60, 'ai: 60 за вікно');
select ok((select retry_after_sec from public.consume_rate_limit(tests.id('ha'), 'ai')) between 1 and 3600, 'ai: вікно — година');
select tests.login_as(tests.id('a_owner'));
-- спільний лічильник household: owner продовжує рахунок member'а (2 події bot уже є)
select is((select hits from public.consume_rate_limit(tests.id('ha'), 'bot')), 3, 'лічильник спільний для учасників');
select is((select count(*) from (select public.consume_rate_limit(tests.id('ha'), 'bot') from generate_series(1, 57)) x), 57::bigint, 'ще 57 подій');
select is((select allowed from public.consume_rate_limit(tests.id('ha'), 'bot')), false, '61-ша подія — понад ліміт');
select throws_ok(format($$select public.consume_rate_limit(%L, 'bot')$$, tests.id('hb')), 'P0002', null, 'чужий household — ні');
select throws_ok(format($$select public.consume_rate_limit(%L, 'sms')$$, tests.id('ha')), '22023', null, 'невідомий кошик');
select throws_ok($$select count(*) from private.rate_limit_counters$$, '42501', null, 'лічильники напряму недоступні');
select tests.login_anon();
select throws_ok(format($$select public.consume_rate_limit(%L, 'bot')$$, tests.id('ha')), '42501', null, 'anon не викликає');

-- ---------- алерти витрат на AI ----------
select tests.login_as(tests.id('a_owner'));
select public.set_ai_daily_limit(tests.id('ha'), 1.00);
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'advisor', 'openai', 'gpt-4.1', 'ok', 0.30, 900);
select tests.logout();
select is((select count(*) from private.jobs where kind = 'ai_cost_alert'), 0::bigint, '30% — без алерту');
select tests.login_as(tests.id('a_member'));
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'parse_receipt', 'openai', 'gpt-4.1-mini', 'ok', 0.25, 900);
select tests.logout();
select is((select payload->>'threshold' from private.jobs where kind = 'ai_cost_alert'), '50', 'учасник перетнув 50% — задача власнику');
select tests.login_as(tests.id('a_member'));
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'advisor', 'openai', 'gpt-4.1', 'ok', 0.50, 900);
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'advisor', 'openai', 'gpt-4.1', 'ok', 0.10, 900);
select tests.logout();
select is((select array_agg((payload->>'threshold')::int order by id) from private.jobs where kind = 'ai_cost_alert'),
  array[50, 100], 'стрибок 55% → 105%: одне повідомлення про 100%, 80% лише позначено');
select is((select count(*) from private.ai_cost_alerts where household_id = tests.id('ha')), 3::bigint, 'кожен поріг — раз на день');
select is((select (payload->>'spent_usd')::numeric from private.jobs where kind = 'ai_cost_alert' and payload->>'threshold' = '100'), 1.05, 'у задачі сума за день');

select tests.login_as(tests.id('b_owner'));
select public.set_ai_daily_limit(tests.id('hb'), 0);
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('hb'), 'advisor', 'openai', 'gpt-4.1', 'ok', 5, 900);
select tests.logout();
select is((select count(*) from private.jobs where kind = 'ai_cost_alert' and household_id = tests.id('hb')), 0::bigint, 'AI вимкнено (ліміт 0) — без алертів');

-- ---------- отримувачі й здоровʼя (service_role) ----------
select tests.login_as(tests.id('a_owner'));
select tests.remember('owner_tg', (select token from public.create_telegram_link_token(tests.id('ha'))));
select tests.as_service_role();
select public.consume_telegram_link_token(tests.val('owner_tg'), 222222, 'a_owner_tg');
select results_eq(format($$select telegram_user_id from public.bot_owner_recipients(%L)$$, tests.id('ha')),
  $$values (222222::bigint)$$, 'алерт лише власнику (member з Telegram — ні)');
select is((public.ops_health())->>'db', 'ok', 'ops_health відповідає');
select ok((public.ops_health())->'jobs' ? 'overdue', 'стан черги в ops_health');
select is((public.ops_health())->'last_backup', 'null'::jsonb, 'бекапів ще не було');
select public.ops_record_backup('2026/11/24/crab-20261124T003000Z.tar.gz.enc', 2400000);
select is(((public.ops_health())->'last_backup'->>'bytes')::bigint, 2400000::bigint, 'останній бекап видно');
select ok(exists (select 1 from jsonb_array_elements((public.ops_health())->'cron') c where c->>'name' = 'purge-ops'), 'cron purge-ops заплановано');

select tests.login_as(tests.id('a_owner'));
select throws_ok($$select public.ops_health()$$, '42501', null, 'ops_health — не для користувачів');
select throws_ok(format($$select * from public.bot_owner_recipients(%L)$$, tests.id('ha')), '42501', null, 'отримувачі — лише service_role');
select throws_ok($$select public.ops_record_backup('x', 1)$$, '42501', null, 'журнал бекапів — лише service_role');

-- ---------- бакет бекапів ----------
select tests.logout();
select is((select public from storage.buckets where id = 'backups'), false, 'бакет backups приватний');
insert into storage.objects (bucket_id, name, owner) values ('backups', '2026/11/24/test.tar.gz', null);
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from storage.objects where bucket_id = 'backups'), 0::bigint, 'користувач не бачить бекапів');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('backups', 'evil.sql')$$, '42501', null, 'і не пише в бакет');
select tests.login_anon();
select is((select count(*) from storage.objects where bucket_id = 'backups'), 0::bigint, 'anon теж');

select * from finish();
rollback;
