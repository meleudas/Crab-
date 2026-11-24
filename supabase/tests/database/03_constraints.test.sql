-- Інваріанти схеми: гроші, валюти, FX, дати, категорії, перекази, ідемпотентність, аудит.
begin;
\ir _helpers.psql
select no_plan();

-- Усе нижче — від імені owner'а A (як реальний клієнт).
select tests.login_as(tests.id('a_owner'));
insert into public.accounts (household_id, name, type, currency) values (tests.id('ha'), 'USD картка', 'card', 'USD');
select tests.remember('ha_usd', (select id from public.accounts where name = 'USD картка'));
select tests.remember('ha_salary', (select id from public.categories where household_id = tests.id('ha') and name = 'Зарплата'));
select tests.remember('ha_food_root', (select id from public.categories where household_id = tests.id('ha') and name = 'Їжа'));

-- ---------- Гроші ----------
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor) values (%L, %L, 'expense', 0)$$,
  tests.id('ha'), tests.id('ha_card')), '23514', null, 'сума має бути > 0');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor) values (%L, %L, 'expense', -100)$$,
  tests.id('ha'), tests.id('ha_card')), '23514', null, 'від''ємна сума заборонена (знак задає type)');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor) values (%L, %L, 'expense', '65.5')$$,
  tests.id('ha'), tests.id('ha_card')), '22P02', null, 'дробова сума не приймається в bigint (так її надсилає PostgREST)');
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, note) values (%L, %L, 'income', 9223372036854775807, 'max')$$,
  tests.id('ha'), tests.id('ha_card')), 'максимальний bigint приймається');
select is((select data_type from information_schema.columns where table_name = 'transactions' and column_name = 'amount_minor'), 'bigint', 'amount_minor — bigint');
select is((select base_amount_minor from public.transactions where note = 'max'), 9223372036854775807::bigint, 'base_amount = amount для базової валюти');

-- ---------- Валюта рахунку і FX ----------
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, currency) values (%L, %L, 'expense', 100, 'USD')$$,
  tests.id('ha'), tests.id('ha_card')), '23514', null, 'валюта транзакції = валюта рахунку');
select is((select currency::text from public.transactions where note = 'max'), 'UAH', 'валюта підставляється з рахунку');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor) values (%L, %L, 'expense', 1000)$$,
  tests.id('ha'), tests.id('ha_usd')), '23514', null, 'USD у UAH-household без FX-знімка заборонено');
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, base_amount_minor, fx_rate, fx_rate_source, fx_rate_date, note)
  values (%L, %L, 'expense', 1000, 41234, 41.2345, 'nbu', '2026-11-24', 'usd')$$, tests.id('ha'), tests.id('ha_usd')), 'USD-витрата з FX-знімком');
select is((select fx_rate from public.transactions where note = 'usd'), 41.2345::numeric, 'курс зберігається точно (numeric)');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, base_amount_minor, fx_rate, fx_rate_date)
  values (%L, %L, 'expense', 1000, 41234, 41.2345, '2026-11-24')$$, tests.id('ha'), tests.id('ha_usd')), '23514', null, 'курс без джерела заборонено');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, fx_rate, fx_rate_source, fx_rate_date)
  values (%L, %L, 'expense', 1000, 1, 'manual', '2026-11-24')$$, tests.id('ha'), tests.id('ha_card')), '23514', null, 'для базової валюти курс не потрібен');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, base_amount_minor) values (%L, %L, 'expense', 100, 101)$$,
  tests.id('ha'), tests.id('ha_card')), '23514', null, 'base_amount ≠ amount у базовій валюті заборонено');
select throws_ok(format($$update public.households set base_currency = 'USD' where id = %L$$, tests.id('ha')), '23514', null,
  'базову валюту не можна змінити після появи транзакцій');

-- fx_rates
select throws_ok(format($$insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source) values (%L, 'USD', 'USD', 1, '2026-11-01', 'manual')$$,
  tests.id('ha')), '23514', null, 'base ≠ quote');
select throws_ok(format($$insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source) values (%L, 'USD', 'UAH', 0, '2026-11-01', 'manual')$$,
  tests.id('ha')), '23514', null, 'курс > 0');
select throws_ok(format($$insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source) values (%L, 'USD', 'UAH', 41.5, '2026-11-20', 'manual')$$,
  tests.id('ha')), '23505', null, 'один ручний курс на пару/дату в household');
select throws_ok(format($$insert into public.fx_rates (household_id, base_currency, quote_currency, rate, rate_date, source) values (%L, 'USD', 'UAH', 41.5, '2026-11-21', 'nbu')$$,
  tests.id('ha')), '42501', null, 'household не може записати курс як nbu');
select is((select numeric_precision || ',' || numeric_scale from information_schema.columns where table_name = 'fx_rates' and column_name = 'rate'), '20,10',
  'fx_rates.rate — numeric(20,10)');
select tests.as_service_role();
select lives_ok($$insert into public.fx_rates (base_currency, quote_currency, rate, rate_date, source) values ('USD', 'UAH', 41.2345, '2026-11-24', 'nbu')$$,
  'сервер пише глобальний курс НБУ');
select throws_ok($$insert into public.fx_rates (base_currency, quote_currency, rate, rate_date, source) values ('USD', 'UAH', 41.3, '2026-11-24', 'nbu')$$,
  '23505', null, 'один курс НБУ на пару/дату');
select throws_ok($$insert into public.fx_rates (base_currency, quote_currency, rate, rate_date, source) values ('USD', 'UAH', 41.3, '2026-11-25', 'manual')$$,
  '23514', null, 'ручний курс має належати household');
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.fx_rates where source = 'nbu'), 1::bigint, 'учасники бачать глобальні курси НБУ');

-- ---------- Дати ----------
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, note) values (%L, %L, 'expense', 100, '2026-11-23T23:30:00Z', 'midnight')$$,
  tests.id('ha'), tests.id('ha_card')), 'транзакція о 01:30 за Києвом');
select is((select local_date from public.transactions where note = 'midnight'), '2026-11-24'::date, 'local_date рахується в таймзоні household (Kyiv), не в UTC');
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, local_date, note) values (%L, %L, 'expense', 100, '2026-11-23T23:30:00Z', '2026-11-23', 'explicit')$$,
  tests.id('ha'), tests.id('ha_card')), 'явна local_date від клієнта');
select is((select local_date from public.transactions where note = 'explicit'), '2026-11-23'::date, 'явна local_date не перезаписується');
select lives_ok($$update public.transactions set occurred_at = '2026-07-01T21:30:00Z' where note = 'midnight'$$, 'зміна occurred_at');
select is((select local_date from public.transactions where note = 'midnight'), '2026-07-02'::date, 'local_date перераховується при зміні occurred_at (літній час UTC+3)');
-- Зміна таймзони household не перераховує існуючі дати
select lives_ok(format($$update public.households set time_zone = 'America/New_York' where id = %L$$, tests.id('ha')), 'owner змінює таймзону');
select is((select local_date from public.transactions where note = 'midnight'), '2026-07-02'::date, 'існуючі local_date не перераховуються');
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, occurred_at, note) values (%L, %L, 'expense', 100, '2026-11-24T03:00:00Z', 'ny')$$,
  tests.id('ha'), tests.id('ha_card')), 'нова транзакція після зміни таймзони');
select is((select local_date from public.transactions where note = 'ny'), '2026-11-23'::date, 'нові транзакції — у новій таймзоні');
select throws_ok(format($$update public.households set month_start_day = 29 where id = %L$$, tests.id('ha')), '23514', null, 'month_start_day 1..28');
select is((select data_type from information_schema.columns where table_name = 'transactions' and column_name = 'occurred_at'), 'timestamp with time zone', 'occurred_at — timestamptz');

-- ---------- Категорії ----------
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, category_id) values (%L, %L, 'expense', 100, %L)$$,
  tests.id('ha'), tests.id('ha_card'), tests.id('ha_salary')), '23514', null, 'витрата не може мати категорію доходу');
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, category_id) values (%L, %L, 'income', 100, %L)$$,
  tests.id('ha'), tests.id('ha_card'), tests.id('ha_salary')), 'дохід з категорією доходу');
select throws_ok(format($$insert into public.categories (household_id, parent_id, name) values (%L, %L, '3-й рівень')$$,
  tests.id('ha'), tests.id('ha_food')), '23514', null, 'максимум два рівні категорій');
select throws_ok(format($$insert into public.categories (household_id, parent_id, kind, name) values (%L, %L, 'income', 'X')$$,
  tests.id('ha'), tests.id('ha_food_root')), '23514', null, 'kind підкатегорії = kind батьківської');
select throws_ok(format($$insert into public.categories (household_id, parent_id, name) values (%L, %L, 'продукти')$$,
  tests.id('ha'), tests.id('ha_food_root')), '23505', null, 'унікальна назва в межах батьківської (без урахування регістру)');
select lives_ok(format($$insert into public.categories (household_id, name) values (%L, 'Продукти')$$, tests.id('ha')),
  'та сама назва на іншому рівні дозволена');

-- ---------- Перекази ----------
select throws_ok(format($$insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor) values (%L, %L, %L, 100)$$,
  tests.id('ha'), tests.id('ha_card'), tests.id('ha_card')), '23514', null, 'переказ на той самий рахунок заборонено');
select throws_ok(format($$insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor, to_amount_minor) values (%L, %L, %L, 100, 99)$$,
  tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings')), '23514', null, 'переказ в одній валюті — однакові суми');
select throws_ok(format($$insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor) values (%L, %L, %L, 100)$$,
  tests.id('ha'), tests.id('ha_usd'), tests.id('ha_card')), '23514', null, 'міжвалютний переказ потребує курсу');
select lives_ok(format($$insert into public.transfers (household_id, from_account_id, to_account_id, from_amount_minor, to_amount_minor, fx_rate, fx_rate_source, note)
  values (%L, %L, %L, 10000, 412345, 41.2345, 'manual', 'fx transfer')$$, tests.id('ha'), tests.id('ha_usd'), tests.id('ha_card')), 'міжвалютний переказ з курсом');

-- Перекази не впливають на витрати; баланс = початковий + транзакції ± перекази.
select is((select coalesce(sum(base_amount_minor), 0) from public.transactions
            where household_id = tests.id('ha') and type = 'expense' and deleted_at is null
              and local_date between '2026-11-01' and '2026-11-30'),
  (125000 + 5000 + 3000 + 41234 + 100 + 100)::numeric, 'витрати листопада без переказів (UAH-еквівалент, з особистими)');

-- ---------- Ідемпотентність ----------
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, source, idempotency_key) values (%L, %L, 'expense', 100, 'telegram_text', 'tg:42')$$,
  tests.id('ha'), tests.id('ha_card')), 'перша доставка Telegram-апдейту');
select throws_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, source, idempotency_key) values (%L, %L, 'expense', 100, 'telegram_text', 'tg:42')$$,
  tests.id('ha'), tests.id('ha_card')), '23505', null, 'повторна доставка не створює дубль');
select tests.login_as(tests.id('b_owner'));
select lives_ok(format($$insert into public.transactions (household_id, account_id, type, amount_minor, idempotency_key) values (%L, %L, 'expense', 100, 'tg:42')$$,
  tests.id('hb'), tests.id('hb_cash')), 'ключ ідемпотентності унікальний у межах household');

-- ---------- Аудит ----------
select tests.logout();
select ok((select count(*) from public.audit_log where entity_type = 'transactions' and action = 'insert' and household_id = tests.id('ha')) >= 5,
  'кожна вставка транзакції потрапляє в аудит');
select is((select after ->> 'note' from public.audit_log where entity_type = 'transactions' and action = 'update' order by id desc limit 1), 'midnight',
  'аудит зберігає стан after');
select ok((select before is not null from public.audit_log where entity_type = 'transactions' and action = 'update' order by id desc limit 1),
  'аудит зберігає стан before');
set local app.channel = 'telegram';
select tests.as_service_role();
insert into public.transactions (household_id, account_id, type, amount_minor, user_id, note)
  values (tests.id('ha'), tests.id('ha_card'), 'expense', 777, tests.id('a_member'), 'from bot');
select tests.logout();
select is((select channel::text from public.audit_log where after ->> 'note' = 'from bot'), 'telegram', 'канал береться з app.channel');

-- ---------- Індекс під основний запит ----------
select has_index('public', 'transactions', 'transactions_period_category_idx', 'індекс «витрати за період по категоріях»');
select ok((select indexdef like '%(household_id, type, local_date, category_id)%' from pg_indexes where indexname = 'transactions_period_category_idx'),
  'індекс покриває household_id, type, local_date, category_id');

-- ---------- Кожна доменна таблиця має household_id ----------
select is(
  (select array_agg(t order by t) from unnest(array['profiles', 'household_invites', 'telegram_links', 'telegram_link_tokens', 'accounts',
          'categories', 'transactions', 'transfers', 'audit_log']) t
    where not exists (select 1 from information_schema.columns c
                       where c.table_schema = 'public' and c.table_name = t and c.column_name = 'household_id' and c.is_nullable = 'NO')),
  null, 'household_id NOT NULL у кожній доменній таблиці');

select * from finish();
rollback;
