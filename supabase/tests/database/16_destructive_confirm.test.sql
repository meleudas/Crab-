-- Підтвердження важливих видалень кодом з пошти: токен обовʼязковий, одноразовий,
-- привʼязаний до користувача / дії / цілей, з терміном і лімітом спроб.
begin;
\ir _helpers.psql
select no_plan();

-- ---------- прямий виклик без токена ----------
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.delete_household(%L)$$, tests.id('ha')), '42501', null,
  'delete_household без підтвердження заборонений');
select throws_ok(format($$update public.accounts set deleted_at = now() where id = %L$$, tests.id('ha_card')),
  '42501', null, 'архів рахунку з операціями без підтвердження заборонений');
select throws_ok(format($$delete from public.profiles where user_id = %L and household_id = %L$$, tests.id('a_member'), tests.id('ha')),
  '42501', null, 'виключення учасника без підтвердження заборонене');

-- порожній рахунок можна архівувати без листа
insert into public.accounts (household_id, name, type, currency)
  values (tests.id('ha'), 'Порожній', 'cash', 'UAH');
select tests.remember('ha_empty', (select id::text from public.accounts where name = 'Порожній' and household_id = tests.id('ha')));
select lives_ok(format($$select public.execute_destructive_action('archive_account', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('ha_empty')), 'порожній рахунок — без листа');
select ok((select deleted_at is not null from public.accounts where id = tests.id('ha_empty')), 'порожній рахунок в архіві');

-- ціль без внесків — без листа; з внесками — лише з кодом
insert into public.goals (household_id, name, target_minor) values (tests.id('ha'), 'Порожня ціль', 100000);
select tests.remember('g_empty', (select id::text from public.goals where name = 'Порожня ціль' and household_id = tests.id('ha')));
insert into public.goals (household_id, name, target_minor) values (tests.id('ha'), 'Ціль з внесками', 100000);
select tests.remember('g_full', (select id::text from public.goals where name = 'Ціль з внесками' and household_id = tests.id('ha')));
insert into public.goal_contributions (household_id, goal_id, amount_minor, local_date)
  values (tests.id('ha'), tests.id('g_full'), 5000, '2026-11-01');
select lives_ok(format($$select public.execute_destructive_action('delete_goal', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('g_empty')), 'порожню ціль видаляємо без листа');
select throws_ok(format($$select public.execute_destructive_action('delete_goal', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('g_full')), '42501', null, 'ціль з внесками потребує листа');
select throws_ok(format($$delete from public.goals where id = %L$$, tests.id('g_full')),
  '42501', null, 'прямий DELETE цілі з внесками заборонений');

-- ---------- невірний / прострочений / повторно використаний код ----------
select tests.remember('cid_bad', tests.issue_confirmation('archive_account', tests.id('ha'), array[tests.id('ha_card')], '123456'));
select is((select public.execute_destructive_confirmation(tests.id('cid_bad'), '000000')->>'hint'),
  'confirmation_invalid', 'невірний код');

-- ліміт спроб (інкремент має зберегтися, тому не RAISE)
select tests.remember('cid_lock', tests.issue_confirmation('archive_account', tests.id('ha'), array[tests.id('ha_card')], '654321'));
select is((select public.execute_destructive_confirmation(tests.id('cid_lock'), '000000')->>'hint'), 'confirmation_invalid', 'спроба 1');
select is((select public.execute_destructive_confirmation(tests.id('cid_lock'), '000000')->>'hint'), 'confirmation_invalid', 'спроба 2');
select is((select public.execute_destructive_confirmation(tests.id('cid_lock'), '000000')->>'hint'), 'confirmation_invalid', 'спроба 3');
select is((select public.execute_destructive_confirmation(tests.id('cid_lock'), '000000')->>'hint'), 'confirmation_invalid', 'спроба 4');
select is((select public.execute_destructive_confirmation(tests.id('cid_lock'), '000000')->>'hint'), 'confirmation_locked', 'пʼята невдала спроба блокує');
select is((select public.execute_destructive_confirmation(tests.id('cid_lock'), '654321')->>'hint'),
  'confirmation_locked', 'навіть правильний код після ліміту не проходить');

-- прострочений
select tests.remember('cid_exp', tests.issue_confirmation('archive_account', tests.id('ha'), array[tests.id('ha_card')], '111111'));
select tests.expire_confirmation(tests.id('cid_exp'));
select is((select public.execute_destructive_confirmation(tests.id('cid_exp'), '111111')->>'hint'),
  'confirmation_expired', 'прострочений код');

-- чужий користувач не використає чужий виклик
select tests.remember('cid_owner', tests.issue_confirmation('archive_account', tests.id('ha'), array[tests.id('ha_card')], '222222'));
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.execute_destructive_confirmation(%L, '222222')$$, tests.id('cid_owner')),
  'P0002', null, 'чужий користувач не бачить виклик');
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select public.preview_destructive_action('archive_account', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('ha_card')), '42501', null, 'чужий household: превʼю заборонене');

-- невідповідність дії: токен на архів рахунку не видаляє household
select tests.login_as(tests.id('a_owner'));
select throws_ok(format($$select public.delete_household(%L)$$, tests.id('ha')), '42501', null,
  'токен іншої дії не підходить: delete_household як і раніше вимагає свого підтвердження');

-- ---------- успішний архів рахунку з операціями + повторне використання ----------
select tests.remember('cid_ok', tests.issue_confirmation('archive_account', tests.id('ha'), array[tests.id('ha_savings')], '333333',
  'magic-link-token-aaaaaaaaaaaaaaaaaaaaaaaaaaaa'));
select lives_ok(format($$select public.execute_destructive_confirmation(%L, '333333')$$, tests.id('cid_ok')),
  'валідний код архівує рахунок із переказами');
select ok((select deleted_at is not null from public.accounts where id = tests.id('ha_savings')), 'рахунок в архіві');
select is((select public.execute_destructive_confirmation(tests.id('cid_ok'), '333333')->>'hint'),
  'confirmation_used', 'повторне використання коду заборонене');

-- відновимо рахунок, щоб не ламати подальші перевірки
update public.accounts set deleted_at = null, is_active = true where id = tests.id('ha_savings');

-- посилання з листа теж працює
select tests.remember('cid_link', tests.issue_confirmation('archive_account', tests.id('ha'), array[tests.id('ha_savings')], '444444',
  'magic-link-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbb'));
select lives_ok(format($$select public.execute_destructive_confirmation(%L, null, 'magic-link-token-bbbbbbbbbbbbbbbbbbbbbbbbbbbb')$$,
  tests.id('cid_link')), 'підтвердження за посиланням з листа');
update public.accounts set deleted_at = null, is_active = true where id = tests.id('ha_savings');

-- ---------- масове видалення транзакцій ----------
select tests.remember('t_bulk', (select id::text from public.transactions
  where household_id = tests.id('ha') and note = 'особисте owner' and deleted_at is null limit 1));
select lives_ok(format($$select tests.confirm_execute('delete_transactions_bulk', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('t_bulk')), 'масове видалення після коду');
select ok((select deleted_at is not null from public.transactions where id = tests.id('t_bulk')), 'транзакцію soft-deleted');

-- ---------- видалення цілі з внесками ----------
select lives_ok(format($$select tests.confirm_execute('delete_goal', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('g_full')), 'ціль з внесками видаляється після коду');
select is((select count(*) from public.goals where id = tests.id('g_full')), 0::bigint, 'ціль видалено');

-- ---------- виключення учасника (не останнього) ----------
-- member не може виключити owner
select tests.login_as(tests.id('a_member'));
select throws_ok(format($$select public.preview_destructive_action('remove_member', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('a_owner')), '42501', null, 'member не виключає owner');

-- member може вийти сам
select lives_ok(format($$select tests.confirm_execute('remove_member', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('a_member')), 'member виходить після підтвердження');
select tests.login_as(tests.id('a_owner'));
select is((select count(*) from public.profiles where household_id = tests.id('ha')), 1::bigint, 'лишився лише owner');
select ok((select deleted_at is null from public.households where id = tests.id('ha')), 'household лишився активним');

-- ---------- видалення всіх чеків (owner) ----------
-- якщо чеків немає — лист не потрібен
select is((select (public.preview_destructive_action('delete_all_receipts', tests.id('ha'))) ->> 'requires_email'),
  'false', 'без чеків лист не потрібен');
select lives_ok(format($$select public.execute_destructive_action('delete_all_receipts', %L)$$, tests.id('ha')),
  'видалення порожнього списку чеків');

-- ---------- delete_household + аудит ----------
select tests.remember('ha3', public.create_household('Дача тест', 'Максим'));
select lives_ok(format($$select tests.confirm_execute('delete_household', %L, array[%L]::uuid[])$$,
  tests.id('ha3'), tests.id('ha3')), 'household видаляється після коду');
select ok((select deleted_at is not null from public.my_households() where household_id = tests.id('ha3')),
  'household soft-deleted');
select tests.as_service_role();
select ok((select count(*) from public.audit_log
            where entity_type = 'destructive_confirmations' and action = 'confirm_consume'
              and household_id = tests.id('ha3')) >= 1,
  'успішне підтвердження в audit_log');
select ok((select count(*) from public.audit_log
            where entity_type = 'destructive_confirmations' and action = 'confirm_fail'
              and household_id = tests.id('ha')) >= 1,
  'невдалі спроби в audit_log');
select tests.login_as(tests.id('a_owner'));

-- член не видаляє household навіть із «своїм» викликом (превʼю впаде)
select tests.login_as(tests.id('a_member'));
-- a_member уже вийшов; логінимо нового запрошеного? достатньо перевірити чужий b_owner
select tests.login_as(tests.id('b_owner'));
select throws_ok(format($$select tests.issue_confirmation('delete_household', %L, array[%L]::uuid[])$$,
  tests.id('ha'), tests.id('ha')), '42501', null, 'чужий owner не створює підтвердження на чужий household');

-- видавець кодів доступний лише service_role
select tests.login_as(tests.id('a_owner'));
select throws_ok(
  format($$select public.issue_destructive_confirmation_plain(%L, 'delete_household', %L, array[%L]::uuid[], '123456', 'link-token-for-tests-000000000000000000000000', '{}'::jsonb)$$,
    tests.id('a_owner'), tests.id('ha'), tests.id('ha')),
  '42501', null, 'користувач не видає коди напряму');

select * from finish();
rollback;
