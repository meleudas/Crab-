// Точка входу Telegram-бота для Node: `pnpm --filter @crab/bot start` (див. docs/BOT.md).
// У проді бот працює як Supabase Edge Function (src/edge.ts); цей файл — локальна розробка
// (polling) або власний сервер (BOT_MODE=webhook).
import { botFromEnv, webhookOptionsFromEnv } from './config.js';
import { runPolling, startWebhookServer } from './server.js';

const env = (name: string) => process.env[name];

async function main() {
  const { bot, telegram, logger } = botFromEnv(env);
  console.log(
    process.env.OPENROUTER_API_KEY
      ? 'AI: OpenRouter (розбір тексту, голосові, фото чеків)'
      : 'AI: вимкнено (немає OPENROUTER_API_KEY) — лише правила, без голосових і чеків',
  );
  const mode = process.env.BOT_MODE ?? 'polling';
  if (mode === 'webhook') {
    const options = webhookOptionsFromEnv(env, logger);
    const port = Number(process.env.PORT ?? '8787');
    const publicUrl = process.env.TELEGRAM_WEBHOOK_URL;
    startWebhookServer(bot, { ...options, port });
    if (publicUrl) await telegram.setWebhook(publicUrl, options.secret);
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
