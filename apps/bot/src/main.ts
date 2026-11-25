// Точка входу Telegram-бота: `pnpm --filter @crab/bot start` (див. docs/BOT.md).
import { createBot } from './bot.js';
import { createSupabaseBotBackend } from './supabase-backend.js';
import { runPolling, startWebhookServer } from './server.js';
import { createTelegramApi } from './telegram.js';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`Не задано змінну середовища ${name} (див. .env.example і docs/BOT.md)`);
  return value;
}

async function main() {
  const telegram = createTelegramApi(env('TELEGRAM_BOT_TOKEN'));
  const backend = createSupabaseBotBackend({
    url: env('SUPABASE_URL'),
    anonKey: env('SUPABASE_ANON_KEY'),
    serviceRoleKey: env('SUPABASE_SERVICE_ROLE_KEY'),
    jwtSecret: env('SUPABASE_JWT_SECRET'),
  });
  const bot = createBot({ telegram, backend });
  const mode = process.env.BOT_MODE ?? 'polling';
  if (mode === 'webhook') {
    const secret = env('TELEGRAM_WEBHOOK_SECRET');
    const port = Number(process.env.PORT ?? '8787');
    const publicUrl = process.env.TELEGRAM_WEBHOOK_URL;
    startWebhookServer(bot, { secret, port });
    if (publicUrl) await telegram.setWebhook(publicUrl, secret);
    console.log(`Crab bot: webhook на :${String(port)}/telegram/webhook`);
    return;
  }
  await telegram.deleteWebhook();
  const controller = new AbortController();
  process.on('SIGINT', () => {
    controller.abort();
  });
  process.on('SIGTERM', () => {
    controller.abort();
  });
  console.log('Crab bot: long polling (Ctrl+C — зупинити)');
  await runPolling(bot, telegram, controller.signal);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
