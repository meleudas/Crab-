// Збирає бота в один ESM-файл для Supabase Edge Function (Deno):
// apps/bot/src/edge.ts → supabase/functions/telegram-bot/bundle.js (у .gitignore, перезбирається).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

await build({
  entryPoints: [`${root}apps/bot/src/edge.ts`],
  outfile: `${root}supabase/functions/telegram-bot/bundle.js`,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  conditions: ['worker', 'browser'],
  legalComments: 'none',
  logLevel: 'info',
  banner: { js: '// Згенеровано: pnpm --filter @crab/bot build:edge. Не редагувати вручну.' },
});
