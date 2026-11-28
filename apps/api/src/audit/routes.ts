import { Hono } from 'hono';
import { z } from 'zod';
import { type AppEnv, staffActorOf } from '../context.js';
import type { Db } from '../db/client.js';
import { listAudit } from '../db/read-models.js';
import { ApiError } from '../errors.js';
import { verifyChain } from '../store/hash-chain.js';

const PageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  before: z.coerce.number().int().positive().optional(),
});

const IdSchema = z.string().min(1).max(200);

const HeadQuerySchema = z.object({
  position: z.coerce.number().int().positive().optional(),
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

/**
 * Audit endpoints (mounted behind requireStaff). Rows come from audit_trail: who (actor type,
 * id, session, MFA, approving human) did what (event type) and when, never payloads.
 * - GET /audit/chain[?position=&hash=]   verify the hash chain (optionally against an anchor)
 * - GET /audit/tickets/:ticketId          per ticket
 * - GET /audit/buildings/:buildingId      per building
 * - GET /audit/people/:staffId            per person: yourself, or a lead / senior
 * Pagination: ?limit=1..500 (default 100) & ?before=<position>, newest first.
 */
export const auditRoutes = (dbOf: () => Db): Hono<AppEnv> => {
  const routes = new Hono<AppEnv>();

  routes.get('/chain', async (c) => {
    const q = HeadQuerySchema.parse(c.req.query());
    const expectedHead =
      q.position !== undefined && q.hash !== undefined
        ? { position: q.position, hash: q.hash }
        : undefined;
    const result = await verifyChain(dbOf(), expectedHead ? { expectedHead } : {});
    return c.json(result, result.ok ? 200 : 409);
  });

  routes.get('/tickets/:ticketId', async (c) => {
    const page = PageQuerySchema.parse(c.req.query());
    const ticketId = IdSchema.parse(c.req.param('ticketId'));
    return c.json({
      entries: await listAudit(dbOf(), {
        ticketId,
        limit: page.limit,
        beforePosition: page.before,
      }),
    });
  });

  routes.get('/buildings/:buildingId', async (c) => {
    const page = PageQuerySchema.parse(c.req.query());
    const buildingId = IdSchema.parse(c.req.param('buildingId'));
    return c.json({
      entries: await listAudit(dbOf(), {
        buildingId,
        limit: page.limit,
        beforePosition: page.before,
      }),
    });
  });

  routes.get('/people/:staffId', async (c) => {
    const page = PageQuerySchema.parse(c.req.query());
    const staffId = IdSchema.parse(c.req.param('staffId'));
    const actor = staffActorOf(c);
    const privileged = actor.roles.includes('lead') || actor.roles.includes('senior');
    if (actor.staffId !== staffId && !privileged) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Only leads and seniors may read another person’s trail',
      );
    }
    return c.json({
      entries: await listAudit(dbOf(), {
        actorId: staffId,
        limit: page.limit,
        beforePosition: page.before,
      }),
    });
  });

  return routes;
};
