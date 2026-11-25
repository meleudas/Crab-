// Типи для зібраного bundle.js (джерело — apps/bot/src/monobank-edge.ts).
export declare function createMonobankEdgeHandler(
  env: (name: string) => string | undefined,
): (req: Request) => Promise<Response>;
