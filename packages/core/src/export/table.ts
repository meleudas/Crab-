import type { LocalDate } from '../time/local-date.js';

/** Клітинка таблиці експорту. Числа — десятковий рядок (точно, без float), дати — LocalDate. */
export type ExportCell =
  | { readonly t: 's'; readonly v: string }
  | { readonly t: 'n'; readonly v: string; readonly money?: boolean }
  | { readonly t: 'd'; readonly v: LocalDate }
  | null;

export interface ExportColumn {
  readonly header: string;
  /** Ширина колонки в XLSX (символів). */
  readonly width: number;
}

export interface ExportTable {
  /** Назва аркуша XLSX (до 31 символу). */
  readonly name: string;
  readonly columns: readonly ExportColumn[];
  readonly rows: readonly (readonly ExportCell[])[];
}

export const text = (v: string | null | undefined): ExportCell =>
  v === null || v === undefined || v === '' ? null : { t: 's', v };
export const num = (v: string, isMoney = false): ExportCell => ({ t: 'n', v, money: isMoney });
export const date = (v: LocalDate): ExportCell => ({ t: 'd', v });
