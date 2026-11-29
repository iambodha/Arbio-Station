import { createServer, type Server } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import {
  createSessionSchema,
  modeSchema,
  operatorGrantRequestSchema,
  type GuestSessionCreated,
  type OperatorAccess,
  type Role
} from '@arbio-station/voice-protocol';
import { can, isSafeId, parseBearer, SessionError, type Permission, type SessionController } from '@arbio-station/core';
import { clientKey, hostGuard, originAllowed, originGuard, rateLimit, RateLimiter, type OriginPolicy } from './guards';
import { verifyGrant } from './grants';
import type { VoiceServices } from './services';
import { SocketHub } from './socket';
import { isValidTimeZone } from './tools';

export interface AppOptions {
  controller: SessionController;
  services: VoiceServices;
  allowedOrigins: string[];
  allowedHosts: string[];
  authTimeoutMs?: number;
  warn?: (message: string) => void;
}

export interface ArbioStationServer {
  server: Server;
  hub: SocketHub;
  close(): Promise<void>;
}

const modeBodySchema = z.object({ mode: modeSchema }).strict();

const STATUS: Record<string, number> = { not_found: 404, session_ended: 409, capacity: 503, not_joined: 409, superseded: 409, storage_limited: 507, same_language: 409, invalid_unit: 400 };

interface Authed { sessionId: string; role: Role; staff?: { staffId: string; name: string } }

/**
 * The voice server's HTTP + WebSocket surface (docs/product/CONTRACTS.md §3). It sits behind the
 * `/voice` prefix of the one origin (the proxy strips it). No route reads tokens from URLs; every
 * protected route derives the role from the bearer capability of THIS session.
 *
 * - Guests create a session with their guest token (checked with `GET /guest/stay` on the API).
 * - Staff get operator access to one session from a signed join grant.
 * There is no other way to obtain a session token.
 */
export function createArbioStationServer(options: AppOptions): ArbioStationServer {
  const { controller, services } = options;
  const warn = options.warn ?? (() => undefined);
  const policy: OriginPolicy = { allowedOrigins: new Set(options.allowedOrigins), allowedHosts: new Set(options.allowedHosts.map(h => h.toLowerCase())) };
  const general = new RateLimiter(600, 60_000);
  const creation = new RateLimiter(10, 60_000);
  const grants = new RateLimiter(20, 60_000);
  const authFailures = new RateLimiter(30, 60_000);

  const app = express();
  app.disable('x-powered-by');
  // The proxy is the only client on the wire; rate limits key on its address (local dev, one VM).
  app.set('trust proxy', false);
  app.use(helmet({
    contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' }
  }));
  app.use(hostGuard(policy));
  app.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api', rateLimit(general, 'api'));
  app.use(originGuard(policy));
  app.use(express.json({ limit: '16kb', strict: true, type: 'application/json' }));

  const unauthorized = (req: Request, res: Response): void => {
    if (!authFailures.take(clientKey(req))) { res.status(429).json({ error: 'rate_limited' }); return; }
    res.status(401).json({ error: 'unauthorized' });
  };

  function authorize(permission: Permission | null) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const sessionId = req.params.id;
      const token = parseBearer(req.headers.authorization);
      const found = isSafeId(sessionId) && token ? controller.authenticateDetailed(sessionId, token) : null;
      if (!found || !isSafeId(sessionId)) { unauthorized(req, res); return; }
      if (permission && !can(found.role, permission)) { res.status(403).json({ error: 'forbidden' }); return; }
      res.locals.auth = { sessionId, role: found.role, ...(found.staff ? { staff: found.staff } : {}) } satisfies Authed;
      next();
    };
  }

  const auth = (res: Response): Authed => res.locals.auth as Authed;

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, providers: controller.providers.health(), arbioApi: services.api ? 'configured' : 'not_configured', outboxPending: services.outbox.size() });
  });

  /**
   * Guest session. The guest token is REQUIRED and checked with the API; the reservation, unit
   * and time zone come from the API's answer, never from the body.
   */
  app.post('/api/sessions', rateLimit(creation, 'create'), async (req, res) => {
    if (req.headers.origin !== undefined && !originAllowed(req, policy, true)) { res.status(403).json({ error: 'origin_not_allowed' }); return; }
    const parsed = createSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const missingToken = typeof (req.body as Record<string, unknown> | undefined)?.guestToken !== 'string';
      if (missingToken) { unauthorized(req, res); return; }
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    if (!services.guests.configured) { res.status(503).json({ error: 'arbio_api_not_configured' }); return; }
    const verified = await services.guests.verify(parsed.data.guestToken);
    if (!verified.ok) {
      if (verified.reason === 'invalid') { unauthorized(req, res); return; }
      res.status(503).json({ error: 'upstream_unavailable' });
      return;
    }
    const stay = verified.stay;
    if (parsed.data.unitId !== undefined && parsed.data.unitId !== stay.unit.unitId) { res.status(400).json({ error: 'unit_mismatch' }); return; }
    const created = await controller.createSession({
      language: parsed.data.language,
      humanLanguage: parsed.data.humanLanguage,
      transport: parsed.data.transport,
      unitId: stay.unit.unitId,
      reservationId: stay.reservationId,
      verification: 'guest_token',
      ...(isValidTimeZone(stay.unit.timeZone) ? { timeZone: stay.unit.timeZone } : {})
    });
    services.guests.bind(created.session.id, parsed.data.guestToken, stay);
    services.conversations.started(created.session.id);
    const body: GuestSessionCreated = {
      session: controller.snapshot(created.session.id, 'guest'),
      tokens: { guest: created.tokens.guest },
      links: { guest: created.links.guest },
      verification: 'verified'
    };
    res.status(201).json(body);
  });

  /**
   * Staff join (CONTRACTS.md §3): a grant signed by the API for THIS session becomes an operator
   * token (watch, mode, end) and a human token (the staff member's media seat for take over).
   */
  app.post('/api/sessions/:id/operator', rateLimit(grants, 'grant'), (req, res) => {
    const sessionId = req.params.id;
    const parsed = operatorGrantRequestSchema.safeParse(req.body ?? {});
    if (!isSafeId(sessionId) || !parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    if (!services.grantSecret) { res.status(503).json({ error: 'operator_join_not_configured' }); return; }
    const checked = verifyGrant(parsed.data.grant, { sessionId, secret: services.grantSecret });
    if (!checked.ok) { unauthorized(req, res); return; }
    const record = controller.store.get(sessionId);
    if (!record) { res.status(404).json({ error: 'not_found' }); return; }
    if (record.status !== 'active') { res.status(409).json({ error: 'session_ended' }); return; }
    const expiresAt = new Date(Date.now() + services.staffTokenTtlMs);
    const staff = { staffId: checked.grant.staffId, name: checked.grant.name };
    const body: OperatorAccess = {
      operatorToken: controller.store.grantToken(sessionId, 'operator', staff, expiresAt),
      humanToken: controller.store.grantToken(sessionId, 'human', staff, expiresAt),
      expiresAt: expiresAt.toISOString()
    };
    res.json(body);
  });

  app.get('/api/sessions/:id', authorize(null), (_req, res) => {
    const { sessionId, role } = auth(res);
    res.json(controller.snapshot(sessionId, role));
  });

  /** Current ticket proposals (guest-safe), e.g. after a reconnect. */
  app.get('/api/sessions/:id/proposals', authorize(null), (_req, res) => {
    res.json({ proposals: services.proposals.list(auth(res).sessionId) });
  });

  /** Take over (`direct` / `translated`) and hand back (`ai`): operators of this session only. */
  app.post('/api/sessions/:id/mode', authorize('changeMode'), async (req, res) => {
    const parsed = modeBodySchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role, staff } = auth(res);
    await controller.setMode(sessionId, parsed.data.mode, role);
    services.conversations.setHandledBy(sessionId, parsed.data.mode === 'ai' || !staff ? { kind: 'ai' } : { kind: 'staff', staffId: staff.staffId, name: staff.name });
    res.json(controller.snapshot(sessionId, role));
  });

  app.post('/api/sessions/:id/end', authorize('endSession'), async (_req, res) => {
    const { sessionId, role } = auth(res);
    await controller.end(sessionId, role, 'ended via API');
    hub.sessionEnded(sessionId);
    res.json(controller.snapshot(sessionId, role));
  });

  app.get('/api/sessions/:id/export', authorize('export'), (_req, res) => {
    const { sessionId, role } = auth(res);
    res.setHeader('Content-Disposition', `attachment; filename="arbio-station-${sessionId}.json"`);
    res.json(controller.exportFor(sessionId, role));
  });

  app.get('/api/sessions/:id/guidance', authorize('viewGuidance'), (_req, res) => {
    res.json({ guidance: controller.guidance(auth(res).sessionId) });
  });

  app.get('/api/sessions/:id/trace', authorize('viewGuidance'), (_req, res) => {
    res.json({ steps: services.traces.list(auth(res).sessionId) });
  });

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'not_found' }); });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof SessionError) { res.status(STATUS[error.code] ?? 400).json({ error: error.code }); return; }
    const status = typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' ? error.status : 500;
    if (status === 413) { res.status(413).json({ error: 'payload_too_large' }); return; }
    if (status >= 400 && status < 500) { res.status(status).json({ error: 'invalid_request' }); return; }
    warn('Unhandled request error.');
    res.status(500).json({ error: 'internal' });
  });

  const server = createServer(app);
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  const hub = new SocketHub({
    controller, policy, warn,
    proposals: sessionId => services.proposals.list(sessionId),
    onProposalAnswer: (sessionId, proposalId, confirm) => {
      try {
        const answered = services.proposals.answer(sessionId, proposalId, confirm);
        return answered.ok ? { ok: true } : { ok: false, code: answered.reason === 'not_found' ? 'proposal_not_found' : 'proposal_not_waiting' };
      } catch {
        warn('Ticket proposal could not be queued.');
        return { ok: false, code: 'proposal_not_queued' };
      }
    },
    redactTrace: (sessionId, step) => services.redactTrace(sessionId, step),
    ...(options.authTimeoutMs ? { authTimeoutMs: options.authTimeoutMs } : {})
  });
  services.setHub(hub);
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));

  let closing: Promise<void> | null = null;
  return {
    server, hub,
    close: () => {
      closing ??= (async () => {
        hub.shutdown();
        await controller.shutdown();
        await services.close();
        await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
      })();
      return closing;
    }
  };
}
