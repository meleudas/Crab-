/**
 * Фаза 10: нічні бекапи БД у приватний бакет Storage `backups`.
 * Дамп робить ops/backup/backup.sh (supabase db dump → tar.gz → опційно openssl), а цей модуль
 * завантажує архів, веде журнал (ops_record_backup → ops_health), прибирає старі копії
 * (BACKUP_RETENTION_DAYS) і пінгує heartbeat uptime-сервісу. Логіка чиста — сховище інʼєктується.
 */

export const BACKUP_BUCKET = 'backups';
export const BACKUP_PREFIX = 'daily';
export const DEFAULT_RETENTION_DAYS = 14;
/** Навіть якщо всі копії старі (бекапи довго падали) — не видаляємо останні N. */
export const KEEP_AT_LEAST = 3;

const NAME_RE = /^crab-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.tar\.gz(\.enc)?$/;

export interface BackupObject {
  name: string;
  bytes?: number;
}

export interface BackupRun {
  objectPath: string | null;
  bytes: number | null;
  status: 'ok' | 'error';
  error?: string;
}

export interface BackupStore {
  upload(path: string, data: Uint8Array): Promise<void>;
  list(prefix: string): Promise<BackupObject[]>;
  remove(paths: string[]): Promise<void>;
  download(path: string): Promise<Uint8Array>;
  record(run: BackupRun): Promise<void>;
}

/** `crab-20261124T003000Z.tar.gz` (+ `.enc`, якщо архів зашифровано). */
export function backupObjectName(at: Date, encrypted: boolean): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
  return `crab-${stamp}.tar.gz${encrypted ? '.enc' : ''}`;
}

export function parseBackupDate(name: string): Date | null {
  const m = NAME_RE.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(`${y ?? ''}-${mo ?? ''}-${d ?? ''}T${h ?? ''}:${mi ?? ''}:${s ?? ''}Z`);
}

/** Які копії видалити: старші за `retentionDays`, але завжди лишаємо `keep` найсвіжіших. */
export function expiredBackups(
  names: string[],
  now: Date,
  retentionDays: number,
  keep = KEEP_AT_LEAST,
): string[] {
  const dated = names
    .map((name) => ({ name, at: parseBackupDate(name) }))
    .filter((x): x is { name: string; at: Date } => x.at !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const cutoff = now.getTime() - retentionDays * 86_400_000;
  return dated
    .slice(keep)
    .filter((x) => x.at.getTime() < cutoff)
    .map((x) => x.name);
}

export function retentionDaysFrom(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : DEFAULT_RETENTION_DAYS;
}

export interface UploadOptions {
  store: BackupStore;
  data: Uint8Array;
  encrypted: boolean;
  /** Імʼя архіву з backup.sh (`crab-<час дампу>.tar.gz[.enc]`); інакше — за поточним часом. */
  name?: string;
  retentionDays: number;
  now?: () => Date;
  heartbeat?: (ok: boolean) => Promise<void>;
  log?: (line: string) => void;
}

export interface UploadResult {
  objectPath: string;
  bytes: number;
  removed: string[];
}

/** Завантажити архів, записати успіх у журнал, прибрати старі копії, пінгнути heartbeat. */
export async function uploadBackup(opts: UploadOptions): Promise<UploadResult> {
  const now = (opts.now ?? (() => new Date()))();
  const log = opts.log ?? (() => undefined);
  const name =
    opts.name !== undefined && parseBackupDate(opts.name)
      ? opts.name
      : backupObjectName(now, opts.encrypted);
  const objectPath = `${BACKUP_PREFIX}/${name}`;
  if (opts.data.byteLength === 0) {
    await opts.store.record({
      objectPath: null,
      bytes: null,
      status: 'error',
      error: 'empty archive',
    });
    await opts.heartbeat?.(false);
    throw new Error('empty backup archive');
  }
  try {
    await opts.store.upload(objectPath, opts.data);
  } catch (error) {
    await opts.store.record({
      objectPath,
      bytes: null,
      status: 'error',
      error: error instanceof Error ? error.message : String(error),
    });
    await opts.heartbeat?.(false);
    throw error;
  }
  await opts.store.record({ objectPath, bytes: opts.data.byteLength, status: 'ok' });
  log(`uploaded ${objectPath} (${opts.data.byteLength} bytes)`);
  let removed: string[] = [];
  try {
    const existing = await opts.store.list(BACKUP_PREFIX);
    removed = expiredBackups(
      existing.map((o) => o.name),
      now,
      opts.retentionDays,
    ).map((name) => `${BACKUP_PREFIX}/${name}`);
    if (removed.length > 0) await opts.store.remove(removed);
    log(`retention ${opts.retentionDays}d: removed ${removed.length}`);
  } catch (error) {
    // Бекап уже збережено — збій прибирання не робить його невдалим, лише попереджаємо.
    log(`retention failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  await opts.heartbeat?.(true);
  return { objectPath, bytes: opts.data.byteLength, removed };
}

/** `latest` → найсвіжіша копія; інакше імʼя файлу або повний шлях `daily/…`. */
export async function resolveBackupPath(store: BackupStore, which: string): Promise<string> {
  if (which !== 'latest') return which.includes('/') ? which : `${BACKUP_PREFIX}/${which}`;
  const names = (await store.list(BACKUP_PREFIX))
    .map((o) => o.name)
    .filter((n) => parseBackupDate(n) !== null)
    .sort();
  const last = names.at(-1);
  if (!last) throw new Error('no backups in storage');
  return `${BACKUP_PREFIX}/${last}`;
}
