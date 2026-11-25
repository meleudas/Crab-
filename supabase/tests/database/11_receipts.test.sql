-- Фаза 6: чеки — RLS і видимість, Storage-політики, розпізнані позиції, збереження чека
-- кількома транзакціями за категоріями, допуск суми, дублікати, /undo чека, ліміт AI, тихі години.
begin;
\ir _helpers.psql
select no_plan();

select tests.login_as(tests.id('a_member'));
select tests.remember('cafe', (select id::text from public.categories where name = 'Кафе й ресторани' and household_id = tests.id('ha')));
select tests.remember('salary', (select id::text from public.categories where name = 'Зарплата' and household_id = tests.id('ha')));
select tests.remember('hhcat', (select id::text from public.categories where name = 'Побутові товари' and household_id = tests.id('ha')));

-- ---------- створення і шлях фото ----------
select tests.remember('r1', (select id::text from public.create_receipt(tests.id('ha'), repeat('a', 64))));
select is((select status from public.receipts where id = tests.id('r1')), 'processing', 'новий чек обробляється');
select is((select storage_path from public.receipts where id = tests.id('r1')), tests.val('ha') || '/' || tests.val('r1') || '.jpg',
  'шлях фото: <household>/<receipt>.jpg');
select throws_ok(format($$select public.create_receipt(%L, %L)$$, tests.id('hb'), repeat('b', 64)), '42501', null,
  'чек у чужому household заборонено');
select throws_ok(format($$select public.create_receipt(%L, 'not-a-hash')$$, tests.id('ha')), '23514', null, 'хеш — sha256 hex');
select throws_ok(format($$update public.receipts set storage_path = 'x/y.jpg' where id = %L$$, tests.id('r1')), '42501', null,
  'шлях фото не змінити');

-- ---------- Storage ----------
select tests.logout();
select is((select public from storage.buckets where id = 'receipts'), false, 'бакет receipts приватний');
select tests.login_as(tests.id('a_member'));
select lives_ok(format($$insert into storage.objects (bucket_id, name, owner_id) values ('receipts', %L, %L)$$,
  tests.val('ha') || '/' || tests.val('r1') || '.jpg', tests.val('a_member')), 'автор вантажить фото у шлях свого чека');
select throws_ok(format($$insert into storage.objects (bucket_id, name) values ('receipts', %L)$$, tests.val('ha') || '/other.jpg'), '42501', null,
  'довільний шлях у бакеті заборонено');

-- ---------- розпізнавання ----------
select public.set_receipt_parse(tests.id('r1'), 'parsed', 'АТБ', 24550, 'UAH', '2026-11-24', '3000123456', 0.91,
  array['items'], '{"model":"fake"}',
  format('[{"name":"Молоко 2.5%%","quantity":"2","amount_minor":8000,"category_id":"%s","category_source":"ai"},
           {"name":"Хліб","amount_minor":3050,"category_id":"%s","category_source":"keywords"},
           {"name":"Порошок пральний","amount_minor":14000,"category_id":"%s","category_source":"ai","needs_review":true},
           {"name":"Знижка","amount_minor":-500,"category_id":"%s"}]',
    tests.val('ha_food'), tests.val('ha_food'), tests.val('hhcat'), tests.val('ha_food'))::jsonb);
select is((select count(*) from public.receipt_items where receipt_id = tests.id('r1')), 4::bigint, '4 позиції збережено');
select is((select position from public.receipt_items where receipt_id = tests.id('r1') and name = 'Знижка'), 4::smallint, 'порядок позицій');
select is((select needs_review from public.receipt_items where receipt_id = tests.id('r1') and name = 'Порошок пральний'), true,
  'позиція «потребує уточнення»');

-- ---------- видимість ----------
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.receipts where id = tests.id('r1')), 1::bigint, 'owner бачить спільний чек member''а');
select is((select count(*) from public.receipt_items where receipt_id = tests.id('r1')), 4::bigint, 'і його позиції');
select is(tests.affected(format($$update public.receipts set merchant = 'X' where id = %L$$, tests.id('r1'))), 0::bigint,
  'owner не змінює чужий чек');
select throws_ok(format($$select * from public.confirm_receipt(%L, %L)$$, tests.id('r1'), tests.id('ha_card')), '42501', null,
  'зберегти чек може лише автор');
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.receipts), 0::bigint, 'чужий household не бачить чеків');
select is((select count(*) from public.receipt_items), 0::bigint, 'і позицій');
select is((select count(*) from storage.objects where bucket_id = 'receipts'), 0::bigint, 'і фото');
select tests.login_anon();
select throws_ok($$select count(*) from public.receipts$$, '42501', null, 'anon не читає чеки');

-- особистий чек member'а: owner бачить, інший member — ні (тут перевіряємо owner і чужого)
select tests.login_as(tests.id('a_member'));
select tests.remember('rp', (select id::text from public.create_receipt(tests.id('ha'), repeat('c', 64), p_is_shared => false)));
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.receipts where id = tests.id('rp')), 1::bigint, 'owner бачить особистий чек member''а');

-- ---------- збереження: групи за категоріями ----------
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select * from public.confirm_receipt(%L, %L, '[{"id":"%s","category_id":"%s"}]')$$, tests.id('r1'), tests.id('ha_card'),
  (select id from public.receipt_items where receipt_id = tests.id('r1') and name = 'Хліб'), tests.val('salary')), '22023', null,
  'категорія доходу для позиції заборонена');
select throws_ok(format($$select * from public.confirm_receipt(%L, %L, p_total_minor => 30000)$$, tests.id('r1'), tests.id('ha_card')), '22023',
  'Items sum 24550 does not match receipt total 30000', 'сума позицій ≠ сума чека → блок');
-- позицію «Хліб» перенесли в Кафе (правка користувача); сума в межах допуску (+2 коп.)
select results_eq(
  format($$select amount_minor, category_id, source::text, note from public.confirm_receipt(%L, %L, '[{"id":"%s","category_id":"%s"}]', p_total_minor => 24552)$$,
    tests.id('r1'), tests.id('ha_card'), (select id from public.receipt_items where receipt_id = tests.id('r1') and name = 'Хліб'), tests.val('cafe')),
  format($$values (7500::bigint, %L::uuid, 'receipt', 'Молоко 2.5%%, Знижка'), (3050::bigint, %L::uuid, 'receipt', 'Хліб'),
                  (14002::bigint, %L::uuid, 'receipt', 'Порошок пральний')$$, tests.val('ha_food'), tests.val('cafe'), tests.val('hhcat')),
  'три транзакції за категоріями; залишок округлення (+2) — у найбільшу групу');
select is((select sum(amount_minor) from public.transactions where receipt_id = tests.id('r1')), 24552::numeric, 'сума транзакцій = сумі чека');
select is((select category_source from public.receipt_items where receipt_id = tests.id('r1') and name = 'Хліб'), 'user', 'правку позначено user');
select is((select status from public.receipts where id = tests.id('r1')), 'saved', 'чек збережено');
select is((select count(*) from public.confirm_receipt(tests.id('r1'), tests.id('ha_card'))), 3::bigint, 'повторне збереження ідемпотентне');
select is((select count(*) from public.transactions where receipt_id = tests.id('r1')), 3::bigint, 'дублів транзакцій немає');
select throws_ok(format($$select public.set_receipt_parse(%L, 'parsed')$$, tests.id('r1')), '22023', null, 'збережений чек не перерозпізнати');
select is(tests.affected(format($$delete from public.receipt_items where receipt_id = %L$$, tests.id('r1'))), 0::bigint,
  'позиції збереженого чека не видалити');

-- ---------- дублікати ----------
select tests.remember('r2', (select id::text from public.create_receipt(tests.id('ha'), repeat('a', 64))));
select results_eq(format($$select id, match from public.find_similar_receipts(%L)$$, tests.id('r2')),
  format($$values (%L::uuid, 'image')$$, tests.id('r1')), 'те саме фото → схожий чек (за хешем)');
select tests.remember('r3', (select id::text from public.create_receipt(tests.id('ha'), repeat('d', 64))));
select public.set_receipt_parse(tests.id('r3'), 'parsed', 'атб', 24552, 'UAH', '2026-11-24');
select results_eq(format($$select id, match from public.find_similar_receipts(%L)$$, tests.id('r3')),
  format($$values (%L::uuid, 'details')$$, tests.id('r1')), 'інше фото, той самий merchant/сума/дата → схожий');
select lives_ok(format($$select * from public.confirm_receipt(%L, %L)$$, tests.id('r3'), tests.id('ha_card')),
  'дубль не блокується: зберегти все одно можна');
select tests.login_as(tests.id('b_owner'));
select is((select count(*) from public.find_similar_receipts(tests.id('r2'))), 0::bigint, 'чужий не бачить схожих');

-- ---------- /undo чека ----------
select tests.login_as(tests.id('a_member'));
select results_eq(format($$select entity_type, entity_id from public.undo_last_entry(%L)$$, tests.id('ha')),
  format($$values ('receipts'::text, %L::uuid)$$, tests.id('r3')), '/undo після чека скасовує чек');
select is((select count(*) from public.transactions where receipt_id = tests.id('r3') and deleted_at is null), 0::bigint,
  'усі транзакції чека видалено');
select results_eq(format($$select entity_type from public.undo_last_entry(%L)$$, tests.id('ha')),
  $$values ('receipts'::text)$$, 'повторний /undo повертає чек');
select is((select count(*) from public.transactions where receipt_id = tests.id('r3') and deleted_at is null), 1::bigint,
  'транзакцію чека відновлено');

-- ---------- скасування ----------
select is(public.discard_receipt(tests.id('r2')), tests.val('ha') || '/' || tests.val('r2') || '.jpg', 'скасування повертає шлях фото');
select is((select status from public.receipts where id = tests.id('r2')), 'discarded', 'чек закрито');
select public.discard_receipt(tests.id('r1'));
select is((select count(*) from public.transactions where receipt_id = tests.id('r1') and deleted_at is null), 0::bigint,
  'скасування збереженого чека видаляє його транзакції');
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.discard_receipt(%L)$$, tests.id('r3')), '42501', null, 'owner не скасовує чужий чек');
select is((select count(*) from storage.objects where bucket_id = 'receipts' and name = tests.val('ha') || '/' || tests.val('r1') || '.jpg'),
  1::bigint, 'owner бачить фото чека member''а (видаляється через Storage API, див. інтеграційний тест)');

-- ---------- ліміт AI ----------
select tests.login_as(tests.id('a_member'));
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'parse_receipt', 'openai', 'gpt-4.1-mini', 'ok', 0.4, 900);
select tests.login_as(tests.id('a_owner'));
insert into public.llm_calls (household_id, purpose, provider, model, status, cost_usd, latency_ms)
  values (tests.id('ha'), 'parse_entry', 'openai', 'gpt-4o-mini', 'ok', 0.25, 500);
select is((select spent_usd from public.ai_usage_today(tests.id('ha'))), 0.65::numeric, 'витрачено за день — усіма учасниками');
select is((select limit_usd from public.ai_usage_today(tests.id('ha'))), 1.00::numeric, 'ліміт за замовчуванням $1');
select is((select count(*) from public.llm_calls), 1::bigint, 'але чужі виклики не видно');
select public.set_ai_daily_limit(tests.id('ha'), 0.5);
select is((select limit_usd from public.ai_usage_today(tests.id('ha'))), 0.50::numeric, 'owner змінює ліміт');
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.set_ai_daily_limit(%L, 5)$$, tests.id('ha')), '42501', null, 'member не змінює ліміт');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select * from public.ai_usage_today(%L)$$, tests.id('ha')), 'P0002', null, 'чужий household — не знайдено');
select tests.as_service_role();
select is((select spent_usd from public.ai_usage_today(tests.id('ha'))), 0.65::numeric, 'бот (service_role) бачить витрати');

-- ---------- алерти: лише перетин, тихі години ----------
select tests.login_as(tests.id('a_owner'));
select tests.remember('budget', (select budget_id::text from public.set_budget_limit(tests.id('ha'), tests.id('ha_food'), '2026-11-01', 100000)));
select tests.login_as(tests.id('a_member'));
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'warning', '2026-11-24'), true, 'попередження');
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'exceeded', '2026-11-24'), true,
  'перевищення того ж дня теж надсилається (перетин порогу)');
select is(public.claim_budget_alert(tests.id('budget'), '2026-11-01', 'exceeded', '2026-11-25'), false, 'рівень — раз на місяць');

select tests.logout();
delete from private.jobs;
select tests.login_as(tests.id('a_member'));
select public.create_transaction(tests.id('ha'), tests.id('ha_card'), 'expense', 100, '2026-11-24T21:00:00Z');
select tests.as_service_role();
select is((select time_zone from public.bot_claim_jobs('budget_check', 10)), 'Europe/Kyiv', 'задача з таймзоною household');
select tests.logout();
select tests.remember('job', (select id::text from private.jobs));
select tests.as_service_role();
select public.bot_defer_job(tests.val('job')::bigint, now() + interval '9 hours');
select tests.logout();
select results_eq(format($$select status, attempts from private.jobs where id = %s$$, tests.val('job')),
  $$values ('pending'::text, 0)$$, 'тихі години: задачу відкладено без витрати спроби');
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.bot_defer_job(%s, now())$$, tests.val('job')), '42501', null, 'користувач не відкладає задачі бота');

select * from finish();
rollback;
