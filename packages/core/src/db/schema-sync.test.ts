/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CURRENCIES, DbConstants } from '../index.js';

const migrationsDir = join(import.meta.dirname, '../../../../supabase/migrations');
const allMigrations = readdirSync(migrationsDir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(join(migrationsDir, f), 'utf8'))
  .join('\n');

describe('DB schema ↔ domain core', () => {
  it('seeds exactly the currencies the core supports, with the same minor units', () => {
    const seeded = [...allMigrations.matchAll(/\('([A-Z]{3})',\s*(\d),\s*'[^']+'\)/g)].map(
      (m) => [m[1], Number(m[2])] as const,
    );
    const core = Object.values(CURRENCIES).map((c) => [c.code, c.minorUnits] as const);
    expect(seeded.sort()).toEqual(core.sort());
  });

  it('generated enum types match the domain vocabulary', () => {
    expect(DbConstants.public.Enums.transaction_type).toEqual(['expense', 'income']);
    expect(DbConstants.public.Enums.fx_rate_source).toEqual(['nbu', 'manual']);
    expect(DbConstants.public.Enums.household_role).toEqual(['owner', 'member']);
  });

  it('household defaults in SQL match the core defaults', () => {
    expect(allMigrations).toContain("base_currency char(3) not null default 'UAH'");
    expect(allMigrations).toContain("time_zone text not null default 'Europe/Kyiv'");
  });
});
