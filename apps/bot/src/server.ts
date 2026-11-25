import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { Bot } from './bot.js';
import type { TgUpdate } from './telegram.js';
import { type WebhookOptions, createRequestHandler } from './webhook.js';

const MAX_BODY = 1_000_000;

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

/** Node-адаптер до Web-обробника (`webhook.ts`): IncomingMessage → Request, Response → ServerResponse. */
export function createWebhookHandler(bot: Bot, options: WebhookOptions) {
  const handle = createRequestHandler(bot, options);
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
    }
    const method = req.method ?? 'GET';
    const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);
    const response = await handle(
      new Request(`http://localhost${req.url ?? '/'}`, { method, headers, body }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(await response.text());
  };
}

export function startWebhookServer(bot: Bot, options: WebhookOptions & { port: number }) {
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

/** Long polling для локальної розробки (без публічного URL). Раз на хвилину — черга алертів. */
export async function runPolling(
  bot: Bot,
  api: { getUpdates(offset: number, timeoutSec: number): Promise<TgUpdate[]> },
  signal: AbortSignal,
): Promise<void> {
  let offset = 0;
  const timer = setInterval(() => {
    bot.notifier.drain(20, { schedules: true }).catch((error: unknown) => {
      console.error('notifier error', error);
    });
  }, 60_000);
  signal.addEventListener('abort', () => {
    clearInterval(timer);
  });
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
