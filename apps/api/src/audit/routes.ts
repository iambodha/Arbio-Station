import { Router } from 'express';
import { z } from 'zod';
import { staffActorOf } from '../context.js';
import type { Db } from '../db/client.js';
import { listAudit } from '../db/read-models.js';
import { ApiError } from '../errors.js';
import { paramOf, queryOf } from '../http/request.js';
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
export const auditRoutes = (dbOf: () => Db): Router => {
  const routes = Router({ caseSensitive: true, strict: true });

  routes.get('/chain', async (req, res) => {
    const q = HeadQuerySchema.parse(queryOf(req));
    const expectedHead =
      q.position !== undefined && q.hash !== undefined
        ? { position: q.position, hash: q.hash }
        : undefined;
    const result = await verifyChain(dbOf(), expectedHead ? { expectedHead } : {});
    res.status(result.ok ? 200 : 409).json(result);
  });

  routes.get('/tickets/:ticketId', async (req, res) => {
    const page = PageQuerySchema.parse(queryOf(req));
    const ticketId = IdSchema.parse(paramOf(req, 'ticketId'));
    res.json({
      entries: await listAudit(dbOf(), {
        ticketId,
        limit: page.limit,
        beforePosition: page.before,
      }),
    });
  });

  routes.get('/buildings/:buildingId', async (req, res) => {
    const page = PageQuerySchema.parse(queryOf(req));
    const buildingId = IdSchema.parse(paramOf(req, 'buildingId'));
    res.json({
      entries: await listAudit(dbOf(), {
        buildingId,
        limit: page.limit,
        beforePosition: page.before,
      }),
    });
  });

  routes.get('/people/:staffId', async (req, res) => {
    const page = PageQuerySchema.parse(queryOf(req));
    const staffId = IdSchema.parse(paramOf(req, 'staffId'));
    const actor = staffActorOf(res);
    const privileged = actor.roles.includes('lead') || actor.roles.includes('senior');
    if (actor.staffId !== staffId && !privileged) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Only leads and seniors may read another person’s trail',
      );
    }
    res.json({
      entries: await listAudit(dbOf(), {
        actorId: staffId,
        limit: page.limit,
        beforePosition: page.before,
      }),
    });
  });

  return routes;
};
