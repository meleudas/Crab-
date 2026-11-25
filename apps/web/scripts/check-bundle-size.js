#!/usr/bin/env node
/** Падає, якщо будь-який JS/CSS у dist перевищує 450 КБ (сирий розмір). */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT = 450 * 1024;
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (/\.(js|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = await walk(dist);
const rows = await Promise.all(
  files.map(async (file) => ({ file, size: (await stat(file)).size })),
);
rows.sort((a, b) => b.size - a.size);
for (const row of rows) {
  const kb = (row.size / 1024).toFixed(1);
  console.log(`${kb.padStart(8)} kB  ${path.relative(dist, row.file)}`);
}
const oversized = rows.filter((row) => row.size > LIMIT);
if (oversized.length > 0) {
  console.error(`\nBundle size check failed: ${oversized.length} asset(s) over 450 kB`);
  process.exit(1);
}
