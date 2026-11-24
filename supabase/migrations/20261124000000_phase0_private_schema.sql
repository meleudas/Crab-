-- Phase 0: мінімальна міграція-каркас.
-- Доменна схема (households, accounts, transactions, ...) і RLS — у фазі 1.
--
-- Схема `private` — для службових функцій (наприклад, хелпери RLS на кшталт
-- private.is_household_member()), які не повинні бути доступні через PostgREST API.
-- Конвенції для наступних міграцій:
--   * гроші — bigint у мінімальних одиницях (копійки/центи) + currency char(3);
--   * моменти часу — timestamptz (UTC), «локальна дата household» — окрема колонка date;
--   * кожна доменна таблиця має household_id і ввімкнений RLS.

create schema if not exists private;

revoke all on schema private from public;
revoke all on schema private from anon, authenticated;
