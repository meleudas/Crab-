-- Фаза 4: Telegram-бот — прив'язка, дедуплікація апдейтів, рахунок за замовчуванням, чернетки,
-- /undo для транзакцій і переказів, канал аудиту з JWT-claim.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- service_role: пошук користувача і дедуплікація ----------
select tests.as_service_role();
select is(public.bot_resolve_telegram_user(111111), tests.id('a_member'), 'активна прив''язка → користувач');
select is(public.bot_resolve_telegram_user(222222), null, 'неприв''язаний Telegram → null');
select is(public.bot_claim_update(1001), true, 'новий апдейт');
select is(public.bot_claim_update(1001), false, 'повторна доставка того ж апдейту → false');
select public.bot_release_update(1001);
select is(public.bot_claim_update(1001), true, 'після release апдейт можна обробити ще раз');
select tests.logout();
-- ≥ 1: у локальній БД можуть лишитися апдейти з інтеграційних тестів бота
select ok(private.purge_telegram_updates('-1 minute') >= 1, 'purge старих апдейтів (cron, від postgres)');
select is((select count(*) from private.telegram_updates where update_id = 1001), 0::bigint, 'апдейт 1001 видалено');

select tests.login_as(tests.id('a_member'));
select throws_ok($$select public.bot_resolve_telegram_user(111111)$$, '42501', null, 'користувач не шукає чужі прив''язки');
select throws_ok($$select public.bot_claim_update(5)$$, '42501', null, 'користувач не пише в дедуплікацію');
select is((select count(*) from public.telegram_links where status = 'active'), 1::bigint, 'member бачить свою прив''язку');
select is(tests.affected($$update public.telegram_links set status = 'revoked', revoked_at = now() where status = 'active'$$), 1::bigint,
  'member відв''язує Telegram');
select tests.as_service_role();
select is(public.bot_resolve_telegram_user(111111), null, 'після відв''язки бот користувача не знаходить');

-- ---------- рахунок за замовчуванням ----------
select tests.login_as(tests.id('a_member'));
select is((select default_account_id from public.my_member_settings(tests.id('ha'))), null, 'спершу не задано');
select public.set_default_account(tests.id('ha'), tests.id('ha_savings'));
select is((select default_account_id from public.my_member_settings(tests.id('ha'))), tests.id('ha_savings'), 'member задає свій рахунок бота');
select is((select role::text from public.my_member_settings(tests.id('ha'))), 'member', 'роль у налаштуваннях');
select throws_ok(format($$select public.set_default_account(%L, %L)$$, tests.id('ha'), tests.id('hb_cash')), 'P0002', null,
  'рахунок іншого household → не знайдено');
select tests.login_as(tests.id('a_owner'));
select is((select default_account_id from public.my_member_settings(tests.id('ha'))), null, 'у owner — свій (не заданий) рахунок');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.set_default_account(%L, null)$$, tests.id('ha')), '42501', null, 'чужий household → заборонено');
select is((select count(*) from public.my_member_settings(tests.id('ha'))), 0::bigint, 'чужі налаштування не видно');

-- ---------- чернетки ----------
select tests.login_as(tests.id('a_member'));
insert into public.bot_drafts (household_id, chat_id, kind, payload) values (tests.id('ha'), 111111, 'transaction', '{"amountMinor": 6500}');
select tests.remember('draft', (select id::text from public.bot_drafts order by id desc limit 1));
select is((select status from public.bot_drafts where id = tests.val('draft')::bigint), 'pending', 'чернетка створена');
select is(tests.affected(format($$update public.bot_drafts set status = 'saved' where id = %s$$, tests.val('draft'))), 1::bigint, 'автор оновлює статус');
select throws_ok(format($$update public.bot_drafts set user_id = %L where id = %s$$, tests.id('a_owner'), tests.val('draft')), '42501', null,
  'автора чернетки не змінити');
select throws_ok(format($$insert into public.bot_drafts (household_id, chat_id, kind) values (%L, 1, 'transaction')$$, tests.id('hb')), '42501', null,
  'чернетка в чужому household заборонена');
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.bot_drafts), 0::bigint, 'owner не бачить чернеток member''а');
select is(tests.affected(format($$update public.bot_drafts set status = 'cancelled' where id = %s$$, tests.val('draft'))), 0::bigint,
  'owner не змінює чернеток member''а');
select tests.login_anon();
select throws_ok($$select count(*) from public.bot_drafts$$, '42501', null, 'anon не читає чернетки');

-- ---------- /undo: транзакції й перекази ----------
select tests.login_as(tests.id('a_member'));
select tests.remember('tx', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 6500, now(), p_source => 'telegram_text')));
select tests.remember('tr', (select id from public.create_transfer(tests.id('ha'), tests.id('ha_card'), tests.id('ha_savings'), 10000, p_source => 'telegram_text')));
select results_eq(format($$select entity_type, entity_id from public.undo_last_entry(%L)$$, tests.id('ha')),
  format($$values ('transfers'::text, %L::uuid)$$, tests.id('tr')), '/undo скасовує останню дію — переказ');
select isnt((select deleted_at from public.transfers where id = tests.id('tr')), null, 'переказ видалено');
select results_eq(format($$select entity_type, entity_id from public.undo_last_entry(%L)$$, tests.id('ha')),
  format($$values ('transfers'::text, %L::uuid)$$, tests.id('tr')), 'повторний /undo скасовує саме скасування (відновлює переказ)');
select is((select deleted_at from public.transfers where id = tests.id('tr')), null, 'переказ відновлено');
select public.delete_transfer(tests.id('tr'));
select public.undo_transfer(tests.id('tr'));
-- остання дія тепер — відновлення переказу; видалимо його і перевіримо, що /undo бачить транзакцію,
-- якщо транзакція змінена пізніше
select public.update_transaction(tests.id('tx'), '{"note": "кава"}');
select results_eq(format($$select entity_type from public.undo_last_entry(%L)$$, tests.id('ha')),
  $$values ('transactions'::text)$$, '/undo скасовує останню дію — редагування транзакції');
select is((select note from public.transactions where id = tests.id('tx')), null, 'нотатку повернуто');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select * from public.undo_last_entry(%L)$$, tests.id('ha')), 'P0002', null, 'чужий household: нічого скасовувати');

-- ---------- аудит: канал з JWT-claim ----------
select tests.login_as(tests.id('a_member'));
select set_config('request.jwt.claims', json_build_object('sub', tests.id('a_member'), 'role', 'authenticated', 'crab_channel', 'telegram')::text, true);
select tests.remember('tx_tg', (select id from public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 100, now(), p_source => 'telegram_text')));
select tests.logout();
select is((select channel::text from public.audit_log where entity_id = tests.id('tx_tg') and action = 'insert'), 'telegram',
  'запит із crab_channel=telegram логуються каналом telegram');
select is((select channel::text from public.audit_log where entity_id = tests.id('tx') and action = 'insert'), 'web',
  'без claim — web');
select is((select count(*) from cron.job where jobname = 'purge-telegram-updates'), 1::bigint, 'pg_cron чистить старі апдейти');

select * from finish();
rollback;
