import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Bot } from './bot.js';
import type { TgUpdate } from './telegram.js';

const MAX_BODY = 1_000_000;

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Обробник webhook: перевіряє X-Telegram-Bot-Api-Secret-Token, віддає 200 одразу після
 * обробки. Повторна доставка того самого update_id відсікається в handleUpdate (bot_claim_update).
 */
export function createWebhookHandler(bot: Bot, options: { secret: string; path?: string }) {
  const path = options.path ?? '/telegram/webhook';
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === 'GET' && req.url === '/healthz') {
      res.writeHead(200).end('ok');
      return;
    }
    if (req.method !== 'POST' || req.url !== path) {
      res.writeHead(404).end();
      return;
    }
    const header = req.headers['x-telegram-bot-api-secret-token'];
    if (typeof header !== 'string' || !sameSecret(header, options.secret)) {
      res.writeHead(401).end();
      return;
    }
    let update: TgUpdate;
    try {
      update = JSON.parse(await readBody(req)) as TgUpdate;
      if (typeof update.update_id !== 'number') throw new Error('no update_id');
    } catch {
      res.writeHead(400).end();
      return;
    }
    await bot.handleUpdate(update);
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  };
}

export function startWebhookServer(
  bot: Bot,
  options: { secret: string; port: number; path?: string },
) {
  const handler = createWebhookHandler(bot, options);
  const server = createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      console.error('webhook error', error);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  server.listen(options.port);
  return server;
}

/** Long polling для локальної розробки (без публічного URL). */
export async function runPolling(
  bot: Bot,
  api: { getUpdates(offset: number, timeoutSec: number): Promise<TgUpdate[]> },
  signal: AbortSignal,
): Promise<void> {
  let offset = 0;
  while (!signal.aborted) {
    try {
      const updates = await api.getUpdates(offset, 25);
      for (const u of updates) {
        offset = u.update_id + 1;
        await bot.handleUpdate(u);
      }
    } catch (error) {
      console.error('polling error', error);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
