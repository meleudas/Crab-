// Типи для зібраного bundle.js (джерело — apps/bot/src/edge.ts).
export declare function createEdgeHandler(
  env: (name: string) => string | undefined,
): (req: Request) => Promise<Response>;
