// Збирає Edge Functions в ESM-файли для Supabase (Deno), у .gitignore, перезбираються:
// apps/bot/src/edge.ts → supabase/functions/telegram-bot/bundle.js (бот);
// apps/bot/src/advisor-edge.ts → supabase/functions/advisor/bundle.js (веб-порадник, фаза 9).
// apps/bot/src/monobank-edge.ts → supabase/functions/monobank/bundle.js (монобанк).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const common = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  conditions: ['worker', 'browser'],
  legalComments: 'none',
  logLevel: 'info',
  banner: { js: '// Згенеровано: pnpm --filter @crab/bot build:edge. Не редагувати вручну.' },
};

await build({
  ...common,
  entryPoints: [`${root}apps/bot/src/edge.ts`],
  outfile: `${root}supabase/functions/telegram-bot/bundle.js`,
});
await build({
  ...common,
  entryPoints: [`${root}apps/bot/src/advisor-edge.ts`],
  outfile: `${root}supabase/functions/advisor/bundle.js`,
});
await build({
  ...common,
  entryPoints: [`${root}apps/bot/src/monobank-edge.ts`],
  outfile: `${root}supabase/functions/monobank/bundle.js`,
});
