import type { Express, Router } from 'express';

/**
 * Aikido Zen hooks, injected so tests run without the agent.
 *
 * Production (src/index.ts): `import '@aikidosec/firewall'` is the very first import, then
 * `{ addExpressMiddleware, setUser }` from the same package are passed in here.
 * - Attack blocking (SQL/NoSQL/shell injection, path traversal, SSRF) works on import; Zen
 *   instruments Express itself (every handler runs with a Zen context built from the request,
 *   incl. `req.body`, which the body limit fills before any route).
 *   Monitoring only by default; blocking mode: AIKIDO_BLOCK=true (read by Zen from the
 *   process environment at startup).
 * - Rate limits and user blocking are configured in the Aikido cloud (AIKIDO_TOKEN); the
 *   middleware added by addExpressMiddleware enforces them. setUser runs first (identify step)
 *   with an opaque id, never names or emails.
 * The local limiter (security/rate-limit.ts) always runs as well, with or without a token.
 */
export interface ZenHooks {
  readonly addExpressMiddleware: (app: Express | Router) => void;
  readonly setUser: (user: { readonly id: string }) => void;
}
