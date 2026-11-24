/**
 * CLI для ops/backup/*.sh (запуск: `pnpm --filter @crab/bot exec tsx src/ops/backup-cli.ts …`).
 *   upload <archive> [--encrypted]  — у бакет backups + журнал + ретеншн + heartbeat
 *   fail <message>                 — записати невдалий запуск (дамп не вдався)
 *   download <latest|name> <out>   — завантажити копію для відновлення
 *   list                           — перелік копій
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, BACKUP_RETENTION_DAYS (14), BACKUP_HEARTBEAT_URL.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { CrabSupabaseClient } from '@crab/supabase';
import { createClient } from '@supabase/supabase-js';
import {
  BACKUP_BUCKET,
  type BackupStore,
  resolveBackupPath,
  retentionDaysFrom,
  uploadBackup,
} from './backups.js';

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

function supabaseStore(): BackupStore {
  const client: CrabSupabaseClient = createClient(
    env('SUPABASE_URL'),
    env('SUPABASE_SERVICE_ROLE_KEY'),
    {
      auth: { persistSession: false },
    },
  );
  const bucket = client.storage.from(BACKUP_BUCKET);
  return {
    async upload(path, data) {
      const { error } = await bucket.upload(path, data, {
        contentType: 'application/octet-stream',
        upsert: false,
      });
      if (error) throw new Error(`upload: ${error.message}`);
    },
    async list(prefix) {
      const { data, error } = await bucket.list(prefix, { limit: 1000 });
      if (error) throw new Error(`list: ${error.message}`);
      return data.map((o) => {
        const size = (o.metadata as { size?: unknown } | null)?.size;
        return typeof size === 'number' ? { name: o.name, bytes: size } : { name: o.name };
      });
    },
    async remove(paths) {
      const { error } = await bucket.remove(paths);
      if (error) throw new Error(`remove: ${error.message}`);
    },
    async download(path) {
      const { data, error } = await bucket.download(path);
      if (error) throw new Error(`download: ${error.message}`);
      return new Uint8Array(await data.arrayBuffer());
    },
    async record(run) {
      const { error } = await client.rpc('ops_record_backup', {
        p_object_path: run.objectPath ?? '',
        p_bytes: run.bytes ?? 0,
        p_status: run.status,
        ...(run.error === undefined ? {} : { p_error: run.error }),
      });
      if (error) throw new Error(`ops_record_backup: ${error.message}`);
    },
  };
}

async function heartbeat(ok: boolean): Promise<void> {
  const url = process.env.BACKUP_HEARTBEAT_URL;
  if (!url) return;
  try {
    // Healthchecks.io / Better Stack heartbeat: `<url>` — успіх, `<url>/fail` — збій.
    await fetch(ok ? url : `${url.replace(/\/$/, '')}/fail`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    console.warn('heartbeat ping failed');
  }
}

async function main(argv: string[]): Promise<void> {
  const [cmd, a, b] = argv;
  const store = supabaseStore();
  switch (cmd) {
    case 'upload': {
      if (!a) throw new Error('usage: upload <archive> [--encrypted]');
      const result = await uploadBackup({
        store,
        data: new Uint8Array(await readFile(a)),
        encrypted: argv.includes('--encrypted'),
        name: basename(a),
        retentionDays: retentionDaysFrom(process.env.BACKUP_RETENTION_DAYS),
        heartbeat,
        log: (line) => {
          console.log(line);
        },
      });
      console.log(JSON.stringify(result));
      return;
    }
    case 'fail':
      await store.record({ objectPath: null, bytes: null, status: 'error', error: a ?? 'failed' });
      await heartbeat(false);
      return;
    case 'download': {
      if (!a || !b) throw new Error('usage: download <latest|name> <out>');
      const path = await resolveBackupPath(store, a);
      await writeFile(b, await store.download(path));
      console.log(path);
      return;
    }
    case 'list':
      for (const o of await store.list('daily')) console.log(`${o.name}\t${String(o.bytes ?? '')}`);
      return;
    default:
      throw new Error('usage: backup-cli.ts upload|fail|download|list …');
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
