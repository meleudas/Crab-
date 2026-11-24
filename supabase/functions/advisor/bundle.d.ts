// Типи для зібраного bundle.js (джерело — apps/bot/src/advisor-edge.ts).
export declare function createAdvisorEdgeHandler(
  env: (name: string) => string | undefined,
): (req: Request) => Promise<Response>;
