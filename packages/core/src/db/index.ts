/**
 * Типи БД, згенеровані з міграцій (`pnpm db:types`). Не редагувати database.types.ts вручну.
 *
 * Увага: Postgres `bigint` (гроші в мінімальних одиницях) генерується як `number`.
 * PostgREST віддає його JSON-числом, тож точність гарантована до Number.MAX_SAFE_INTEGER
 * (≈ 90 трлн грн у копійках). На межі з доменом перетворюйте через `money(row.amount_minor, row.currency)`.
 */
export type {
  CompositeTypes,
  Database,
  Enums,
  Json,
  Tables,
  TablesInsert,
  TablesUpdate,
} from './database.types.js';
export { Constants as DbConstants } from './database.types.js';
