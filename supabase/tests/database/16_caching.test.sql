-- Кеш AI-розбору: свій рядок читається до TTL, чужий недоступний, прострочений
-- не повертається; індекси гарячих запитів на місці.
begin;
\ir _helpers.psql
select no_plan();

select tests.login_as(tests.id('a_owner'));

select is((select public.lookup_ai_parse_cache(
  tests.id('ha'), 'parse_entry',
  repeat('a', 64), repeat('b', 64), 'entry.v1', 'openai/gpt-4o-mini'
)), null, 'порожній кеш — null');

select lives_ok(format($$select public.store_ai_parse_cache(
  %L, 'parse_entry',
  %L, %L, 'entry.v1', 'openai/gpt-4o-mini',
  '{"parser":"ai","entry":{"kind":"transaction"}}'::jsonb, 3600
)$$, tests.id('ha'), repeat('a', 64), repeat('b', 64)), 'власник пише свій рядок');

select is((select public.lookup_ai_parse_cache(
  tests.id('ha'), 'parse_entry',
  repeat('a', 64), repeat('b', 64), 'entry.v1', 'openai/gpt-4o-mini'
)->>'parser'), 'ai', 'той самий ключ — попадання');

select is((select public.lookup_ai_parse_cache(
  tests.id('ha'), 'parse_entry',
  repeat('a', 64), repeat('b', 64), 'entry.v1', 'openai/gpt-4.1-mini'
)), null, 'інша модель — промах');

select throws_ok(format($$select public.store_ai_parse_cache(
  %L, 'parse_entry',
  %L, %L, 'entry.v1', 'openai/gpt-4o-mini',
  '{"x":1}'::jsonb, 3600
)$$, tests.id('hb'), repeat('c', 64), repeat('d', 64)),
  'P0002', null, 'у чужий household не пишемо');

select tests.login_as(tests.id('a_member'));
select is((select public.lookup_ai_parse_cache(
  tests.id('ha'), 'parse_entry',
  repeat('a', 64), repeat('b', 64), 'entry.v1', 'openai/gpt-4o-mini'
)), null, 'учасник не бачить кеш власника (навчання категорій — особисте)');

select lives_ok(format($$select public.store_ai_parse_cache(
  %L, 'parse_receipt',
  %L, %L, 'receipt.v1', 'openai/gpt-4.1-mini',
  '{"ok":true}'::jsonb, 60
)$$, tests.id('ha'), repeat('e', 64), repeat('f', 64)), 'учасник пише свій рядок');

-- прострочений рядок: підміняємо expires_at (тестова роль) і перевіряємо lookup
select tests.logout();
update public.ai_parse_cache
   set created_at = now() - interval '2 minutes',
       expires_at = now() - interval '1 minute'
 where content_hash = repeat('e', 64);
select tests.login_as(tests.id('a_member'));
select is((select public.lookup_ai_parse_cache(
  tests.id('ha'), 'parse_receipt',
  repeat('e', 64), repeat('f', 64), 'receipt.v1', 'openai/gpt-4.1-mini'
)), null, 'прострочений рядок не повертається');

select tests.logout();
select private.purge_ops();
select is((select count(*) from public.ai_parse_cache where content_hash = repeat('e', 64)), 0::bigint,
  'purge-ops прибирає прострочені');
select is((select count(*) from public.ai_parse_cache where content_hash = repeat('a', 64)), 1::bigint,
  'чинні рядки лишаються');

select tests.login_as(tests.id('a_owner'));
select throws_ok($$select count(*) from public.ai_parse_cache$$, '42501', null, 'прямий select заборонений');

select tests.login_anon();
select throws_ok(format($$select public.lookup_ai_parse_cache(
  %L, 'parse_entry', %L, %L, 'entry.v1', 'm'
)$$, tests.id('ha'), repeat('a', 64), repeat('b', 64)), '42501', null, 'anon не читає кеш');

select tests.logout();
select ok(exists (
  select 1 from pg_indexes
   where schemaname = 'public' and indexname = 'transactions_account_period_idx'
), 'індекс транзакцій за рахунком і датою');
select ok(exists (
  select 1 from pg_indexes
   where schemaname = 'public' and indexname = 'transactions_user_period_idx'
), 'індекс транзакцій за учасником і датою');
select ok(exists (
  select 1 from pg_indexes
   where schemaname = 'public' and indexname = 'fx_rates_nbu_date_idx'
), 'індекс курсів НБУ на дату');

select * from finish();
rollback;
