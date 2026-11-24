import type { ExportCell, ExportTable } from './table.js';

export interface CsvOptions {
  /** `uk`: роздільник `;` і десяткова кома (так відкриває Excel з українською локаллю); `en`: `,` і крапка. */
  readonly locale: 'uk' | 'en';
}

function cellText(cell: ExportCell, locale: 'uk' | 'en'): string {
  if (cell === null) return '';
  if (cell.t === 'n') return locale === 'uk' ? cell.v.replace('.', ',') : cell.v;
  if (cell.t === 'd') {
    const [y, m, d] = cell.v.split('-');
    return locale === 'uk' ? `${d ?? ''}.${m ?? ''}.${y ?? ''}` : cell.v;
  }
  return cell.v;
}

function quote(value: string, sep: string): string {
  // захист від формул у табличних редакторах (CSV injection)
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d/.test(value) ? `'${value}` : value;
  return safe.includes(sep) || /["\r\n]/.test(safe) || safe !== value
    ? `"${safe.replace(/"/g, '""')}"`
    : safe;
}

/** CSV з BOM (UTF-8, щоб Excel не зламав кирилицю), рядки через CRLF. */
export function toCsv(table: ExportTable, options: CsvOptions): string {
  const sep = options.locale === 'uk' ? ';' : ',';
  const lines = [
    table.columns.map((c) => quote(c.header, sep)).join(sep),
    ...table.rows.map((row) => row.map((c) => quote(cellText(c, options.locale), sep)).join(sep)),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
