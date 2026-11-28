import type { Hono } from 'hono';
import type { AppEnv } from '../context.js';

/**
 * Aikido Zen hooks, injected so tests run without the agent.
 *
 * Production (src/index.ts): `import '@aikidosec/firewall'` is the very first import, then
 * `{ addHonoMiddleware, setUser }` from the same package are passed in here.
 * - Attack blocking (SQL/NoSQL/shell injection, path traversal, SSRF) works on import.
 *   Monitoring only by default; blocking mode: AIKIDO_BLOCK=true (read by Zen from the
 *   process environment at startup).
 * - Rate limits and user blocking are configured in the Aikido cloud (AIKIDO_TOKEN); the
 *   middleware added by addHonoMiddleware enforces them. setUser runs first (identify step)
 *   with an opaque id, never names or emails.
 * The local limiter (security/rate-limit.ts) always runs as well, with or without a token.
 */
export interface ZenHooks {
  readonly addHonoMiddleware: (app: Hono<AppEnv>) => void;
  readonly setUser: (user: { readonly id: string }) => void;
}
