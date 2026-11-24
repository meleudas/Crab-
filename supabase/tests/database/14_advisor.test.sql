-- Фаза 9: історія порадника й дії з підтвердженням (RLS: кожен бачить лише своє), нові
-- призначення llm_calls, місячний дайджест у черзі.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- історія ----------
select tests.login_as(tests.id('a_member'));
insert into public.advisor_messages (household_id, role, content, scope, channel)
  values (tests.id('ha'), 'user', 'Скільки витратили?', null, 'telegram'),
         (tests.id('ha'), 'assistant', 'Витрати: 1 280 грн', 'Період: листопад 2026', 'telegram');
select is((select count(*) from public.advisor_messages), 2::bigint, 'member бачить свою історію');
select throws_ok(format($$insert into public.advisor_messages (household_id, role, content, channel) values (%L, 'user', 'x', 'web')$$, tests.id('hb')),
  '42501', null, 'у чужий household не пишемо');
select throws_ok(format($$insert into public.advisor_messages (household_id, role, content, channel) values (%L, 'system', 'x', 'web')$$, tests.id('ha')),
  '23514', null, 'лише user/assistant');
select throws_ok(format($$insert into public.advisor_messages (household_id, role, content, channel) values (%L, 'user', '', 'web')$$, tests.id('ha')),
  '23514', null, 'порожнє повідомлення заборонено');

select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.advisor_messages), 0::bigint, 'owner не бачить розмов member''а');
select is(tests.affected($$delete from public.advisor_messages$$), 0::bigint, 'і не видаляє їх');
insert into public.advisor_messages (household_id, role, content, channel) values (tests.id('ha'), 'user', 'моє', 'web');

select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.advisor_messages), 0::bigint, 'чужий household — нічого');

select tests.login_as(tests.id('a_member'));
select is(tests.affected($$delete from public.advisor_messages$$), 2::bigint, 'member очищає свою історію');

-- ---------- дії ----------
insert into public.advisor_actions (household_id, kind, payload, summary)
  values (tests.id('ha'), 'budget', '{"kind":"budget","categoryId":null,"amountMinor":"500000","currency":"UAH","monthKey":"2026-11"}', 'Ліміт бюджету загальний');
select tests.remember('act', (select id::text from public.advisor_actions));
select is((select status from public.advisor_actions where id = tests.id('act')), 'pending', 'нова дія чекає підтвердження');
select throws_ok(format($$insert into public.advisor_actions (household_id, kind, payload, summary) values (%L, 'goal', '{"kind":"budget"}', 'x')$$, tests.id('ha')),
  '23514', null, 'kind і payload узгоджені');
select throws_ok(format($$update public.advisor_actions set summary = 'інше' where id = %L$$, tests.id('act')),
  '42501', null, 'зміст дії незмінний');

select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.advisor_actions), 0::bigint, 'owner не бачить дій member''а');
select is(tests.affected(format($$update public.advisor_actions set status = 'confirmed' where id = %L$$, tests.id('act'))), 0::bigint,
  'і не підтверджує їх');

select tests.login_as(tests.id('a_member'));
-- атомарне «забирання»: друге підтвердження не проходить умову status = 'pending'
select is(tests.affected(format($$update public.advisor_actions set status = 'confirmed' where id = %L and status = 'pending'$$, tests.id('act'))), 1::bigint,
  'підтвердження забирає дію');
select is(tests.affected(format($$update public.advisor_actions set status = 'confirmed' where id = %L and status = 'pending'$$, tests.id('act'))), 0::bigint,
  'вдруге — ні');
select isnt((select resolved_at from public.advisor_actions where id = tests.id('act')), null, 'час рішення записано');
update public.advisor_actions set result_id = gen_random_uuid() where id = tests.id('act');
select throws_ok(format($$update public.advisor_actions set status = 'pending' where id = %L$$, tests.id('act')),
  '23514', null, 'виконану дію не повернути');
select throws_ok(format($$update public.advisor_actions set status = 'cancelled' where id = %L$$, tests.id('act')),
  '23514', null, 'і не скасувати');

-- ---------- llm_calls ----------
insert into public.llm_calls (household_id, purpose, provider, model, prompt_version, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'advisor', 'openai', 'gpt-4.1', 'advisor-v1', 'ok', 0.01, 900),
         (tests.id('ha'), 'digest_comment', 'openai', 'gpt-4.1', 'digest-comment-v1', 'ok', 0.002, 400);
select is((select spent_usd from public.ai_usage_today(tests.id('ha'))), 0.012::numeric, 'порадник і коментар — у спільному денному ліміті');

-- ---------- місячний дайджест ----------
select tests.logout();
select is(private.enqueue_monthly_digests('2026-11-30 20:00+02'), 0, 'не перший день місяця — нічого');
select is(private.enqueue_monthly_digests('2026-12-01 08:30+02'), 0, 'до 09:00 — ще ні');
select is(private.enqueue_monthly_digests('2026-12-01 09:30+02'), 1, 'перший день, 09:00+ — підсумок (лише household з Telegram)');
select is((select dedupe_key from private.jobs where kind = 'monthly_digest'), 'monthly_digest:' || tests.val('ha') || ':2026-11',
  'ключ — household + завершений місяць');
update private.jobs set status = 'done' where kind = 'monthly_digest';
select is(private.enqueue_monthly_digests('2026-12-01 15:00+02'), 0, 'раз на місяць');
update public.households set month_start_day = 5 where id = tests.id('ha');
select is(private.enqueue_monthly_digests('2027-01-01 10:00+02'), 0, 'місяць з 5-го — не 1-го числа');
select is(private.enqueue_monthly_digests('2027-01-05 10:00+02'), 1, 'а 5-го');
select is((select payload ->> 'month_key' from private.jobs where kind = 'monthly_digest' and status = 'pending'), '2027-01',
  'ключ — місяць останнього дня періоду (05.12–04.01 → 2027-01)');
select is((select digests from public.bot_run_schedules('2027-01-05 10:30+02')), 0, 'bot_run_schedules і далі віддає дайджести');

select tests.login_as(tests.id('a_member'));
select throws_ok($$select private.enqueue_monthly_digests()$$, '42501', null, 'користувач не ставить задачі в чергу');

select * from finish();
rollback;
