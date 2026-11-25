import { describe, expect, it } from 'vitest';
import {
  type BackupObject,
  type BackupRun,
  type BackupStore,
  backupObjectName,
  expiredBackups,
  parseBackupDate,
  resolveBackupPath,
  retentionDaysFrom,
  uploadBackup,
} from './backups.js';

function memoryStore(initial: string[] = []) {
  const objects = new Map<string, Uint8Array>(
    initial.map((n) => [`daily/${n}`, new Uint8Array([1])]),
  );
  const runs: BackupRun[] = [];
  let failUpload = false;
  const store: BackupStore = {
    upload(path, data) {
      if (failUpload) return Promise.reject(new Error('storage 503'));
      if (objects.has(path)) return Promise.reject(new Error('exists'));
      objects.set(path, data);
      return Promise.resolve();
    },
    list(prefix): Promise<BackupObject[]> {
      return Promise.resolve(
        [...objects.keys()]
          .filter((k) => k.startsWith(`${prefix}/`))
          .map((k) => ({ name: k.slice(prefix.length + 1) })),
      );
    },
    remove(paths) {
      for (const p of paths) objects.delete(p);
      return Promise.resolve();
    },
    download(path) {
      const v = objects.get(path);
      return v ? Promise.resolve(v) : Promise.reject(new Error('not found'));
    },
    record(run) {
      runs.push(run);
      return Promise.resolve();
    },
  };
  return {
    store,
    objects,
    runs,
    failNext: () => {
      failUpload = true;
    },
  };
}

describe('бекапи (фаза 10)', () => {
  it('імʼя копії ↔ дата, ретеншн лишає мінімум 3 найсвіжіші', () => {
    const at = new Date('2026-11-24T22:30:05.123Z');
    expect(backupObjectName(at, false)).toBe('crab-20261124T223005Z.tar.gz');
    expect(backupObjectName(at, true)).toBe('crab-20261124T223005Z.tar.gz.enc');
    expect(parseBackupDate('crab-20261124T223005Z.tar.gz.enc')?.toISOString()).toBe(
      '2026-11-24T22:30:05.000Z',
    );
    expect(parseBackupDate('notes.txt')).toBeNull();

    const now = new Date('2026-11-24T00:30:00Z');
    const days = Array.from({ length: 20 }, (_, i) =>
      backupObjectName(new Date(now.getTime() - i * 86_400_000), false),
    );
    const expired = expiredBackups([...days, 'README.txt'], now, 14);
    expect(expired).toHaveLength(5); // 15–19 днів тому; «рівно 14» ще лишається
    expect(expired).not.toContain('README.txt');
    // бекапи довго падали — усі старі, але 3 останні не чіпаємо
    expect(expiredBackups(days.slice(15), now, 14)).toEqual([days[18], days[19]]);
    expect(retentionDaysFrom(undefined)).toBe(14);
    expect(retentionDaysFrom('30')).toBe(30);
    expect(retentionDaysFrom('-1')).toBe(14);
  });

  it('upload: журнал ok, старі копії прибрано, heartbeat; збій → журнал error + /fail', async () => {
    const now = new Date('2026-11-24T00:30:00Z');
    const old = backupObjectName(new Date('2026-10-01T00:30:00Z'), true);
    const recent = Array.from({ length: 3 }, (_, i) =>
      backupObjectName(new Date(now.getTime() - (i + 1) * 86_400_000), true),
    );
    const m = memoryStore([old, ...recent]);
    const beats: boolean[] = [];
    const result = await uploadBackup({
      store: m.store,
      data: new Uint8Array([1, 2, 3]),
      encrypted: true,
      retentionDays: 14,
      now: () => now,
      heartbeat: (ok) => {
        beats.push(ok);
        return Promise.resolve();
      },
    });
    expect(result).toEqual({
      objectPath: 'daily/crab-20261124T003000Z.tar.gz.enc',
      bytes: 3,
      removed: [`daily/${old}`],
    });
    expect(m.runs).toEqual([{ objectPath: result.objectPath, bytes: 3, status: 'ok' }]);
    expect(m.objects.size).toBe(4);
    expect(await resolveBackupPath(m.store, 'latest')).toBe(result.objectPath);
    expect(await resolveBackupPath(m.store, recent[0] ?? '')).toBe(`daily/${recent[0] ?? ''}`);

    const named = await uploadBackup({
      store: m.store,
      data: new Uint8Array([9]),
      encrypted: false,
      name: 'crab-20261124T002959Z.tar.gz',
      retentionDays: 14,
      now: () => now,
    });
    expect(named.objectPath).toBe('daily/crab-20261124T002959Z.tar.gz');

    m.failNext();
    await expect(
      uploadBackup({
        store: m.store,
        data: new Uint8Array([1]),
        encrypted: false,
        retentionDays: 14,
        now: () => new Date('2026-11-25T00:30:00Z'),
        heartbeat: (ok) => {
          beats.push(ok);
          return Promise.resolve();
        },
      }),
    ).rejects.toThrow('storage 503');
    expect(m.runs.at(-1)).toMatchObject({ status: 'error', error: 'storage 503' });
    expect(beats).toEqual([true, false]);
    expect(m.runs.filter((r) => r.status === 'ok')).toHaveLength(2);
    await expect(
      uploadBackup({ store: m.store, data: new Uint8Array(), encrypted: false, retentionDays: 14 }),
    ).rejects.toThrow('empty');
  });
});
