import { createServer, type Server } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import {
  caseCategorySchema,
  caseIntakePayloadSchema,
  createSessionSchema,
  modeSchema,
  subTicketStatusSchema,
  teamSchema,
  ticketStatusSchema,
  urgencyLevelSchema,
  type DocumentDisclosure,
  type Role
} from '@arbio-station/voice-contracts';
import { can, isSafeId, parseBearer, SessionError, type Permission, type SessionController } from '@arbio-station/core';
import { TicketError, type TicketListFilter } from '@arbio-station/v2t-tickets';
import type { TranscriptTurn } from '@arbio-station/triage';
import { clientKey, hostGuard, originAllowed, originGuard, rateLimit, RateLimiter, type OriginPolicy } from './guards';
import { type PacingClock, SocketHub } from './socket';
import { createV2TOrchestrator, sanitizeDraftForGuest, type V2TOrchestrator } from './v2t';

export interface AppOptions {
  controller: SessionController;
  allowedOrigins: string[];
  allowedHosts: string[];
  authTimeoutMs?: number;
  /** Snapshot pacing time source (tests only; default: wall clock). */
  pacingClock?: PacingClock;
  warn?: (message: string) => void;
  v2t?: V2TOrchestrator;
}

export interface ArbioStationServer {
  server: Server;
  hub: SocketHub;
  close(): Promise<void>;
}

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 1 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOCUMENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const titleSchema = z.string().trim().min(1).max(200);
const modeBodySchema = z.object({ mode: modeSchema }).strict();
const disclosureSchema = z.object({ maySpeak: z.boolean(), mayDisplay: z.boolean() }).strict() satisfies z.ZodType<DocumentDisclosure>;

const draftFactInputSchema = z.object({
  key: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(500),
  source: z.enum(['guest-said', 'photo', 'reservation', 'house-guide', 'staff']).optional(),
  transcriptItemId: z.string().trim().min(1).max(120).optional(),
  supersedes: z.string().max(60).optional()
}).strict();

const updateCaseDraftBodySchema = z.object({
  summary: z.string().max(4_000).optional(),
  category: caseCategorySchema.optional(),
  facts: z.array(draftFactInputSchema).max(60).optional(),
  replaceFacts: z.boolean().optional(),
  attemptedSteps: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  readyToSubmit: z.boolean().optional()
}).strict();

const submitCaseBodySchema = z.object({
  summary: z.string().max(4_000).optional(),
  category: caseCategorySchema.optional(),
  facts: z.array(draftFactInputSchema).max(60).optional(),
  replaceFacts: z.boolean().optional(),
  attemptedSteps: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  situationId: z.string().trim().min(1).max(40).optional(),
  estimatedCostEur: z.number().nonnegative().max(1_000_000).optional()
}).strict();

const approveActionBodySchema = z.object({
  editedDraft: z.string().max(4_000).optional(),
  subTicketId: z.string().trim().min(1).max(120).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict();

const rejectActionBodySchema = z.object({
  reason: z.string().trim().max(500).optional(),
  subTicketId: z.string().trim().min(1).max(120).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict();

const updateSubTicketBodySchema = z.object({
  status: subTicketStatusSchema.optional(),
  owner: z.string().trim().max(120).optional(),
  note: z.string().trim().max(500).optional(),
  waitingOn: z.enum(['guest', 'vendor', 'parts', 'owner', 'access', 'approval']).nullable().optional(),
  forceUnblock: z.boolean().optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict();

const resolveTicketBodySchema = z.object({
  status: z.enum(['resolved', 'closed']).optional(),
  resolutionSummary: z.string().trim().max(2_000).optional(),
  guestMessage: z.string().trim().max(500).optional(),
  autoDraftKb: z.boolean().optional(),
  kbProposal: z.object({
    title: z.string().trim().min(1).max(500),
    proposedContent: z.string().trim().min(1).max(4_000),
    targetLayer: z.enum(['unit', 'building', 'property', 'city']).optional(),
    rationale: z.string().trim().max(500).optional()
  }).strict().optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict();

const replayTicketBodySchema = z.object({
  situationId: z.string().trim().min(1).max(40).optional(),
  eventIndex: z.number().int().nonnegative().max(100).optional(),
  eventText: z.string().trim().min(1).max(2_000).optional(),
  customText: z.string().trim().min(1).max(2_000).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict();

const proactiveTriggerBodySchema = z.object({
  signalId: z.string().trim().min(1).max(120).optional(),
  situationId: z.string().trim().min(1).max(40).optional()
}).strict().refine(v => Boolean(v.signalId || v.situationId), {
  message: 'signalId or situationId is required'
});

const kbApproveBodySchema = z.object({
  actor: z.string().trim().min(1).max(120).optional(),
  forceAllowNonPiiGateFailure: z.boolean().optional()
}).strict();

const kbRejectBodySchema = z.object({
  reason: z.string().trim().max(500).optional(),
  actor: z.string().trim().min(1).max(120).optional()
}).strict();

function hasValidImageMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/jpeg') {
    return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      bytes.byteLength >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    );
  }
  return false;
}
/**
 * Approval body. Empty/absent keeps the repository's private default; guest disclosure is only
 * ever an explicit operator decision: `{ "disclosure": { "maySpeak": bool, "mayDisplay": bool } }`
 * (the bare `{ "maySpeak", "mayDisplay" }` form is accepted as the same decision).
 */
const approveBodySchema = z.union([
  z.object({ disclosure: disclosureSchema.optional() }).strict(),
  disclosureSchema
]);

/**
 * Known, safe context failure codes → stable client codes with our own fixed wording. Repository
 * messages, details and causes are never echoed (they may contain internal paths or parser output).
 */
const CONTEXT_ERRORS: Record<string, { status: number; error: string; message: string }> = {
  PDF_MALFORMED: { status: 422, error: 'pdf_malformed', message: 'The PDF could not be read. Export it again as a standard PDF and retry.' },
  PDF_PASSWORD_PROTECTED: { status: 422, error: 'pdf_password_protected', message: 'The PDF is password protected. Upload an unprotected copy.' },
  PDF_TOO_LARGE: { status: 413, error: 'file_too_large', message: 'The PDF exceeds the 10 MB limit.' },
  PDF_TOO_MANY_PAGES: { status: 422, error: 'pdf_too_many_pages', message: 'The PDF has too many pages (limit 100).' },
  PDF_TEXT_TOO_LARGE: { status: 422, error: 'pdf_text_too_large', message: 'The PDF contains more text than can be indexed. Split it into smaller documents.' },
  OCR_REQUIRED: { status: 422, error: 'ocr_required', message: 'No readable text was found; the pages appear to be scanned images. Upload a text-based PDF (OCR is not available).' },
  DOCUMENT_NOT_FOUND: { status: 404, error: 'not_found', message: 'Document not found for this unit.' },
  INVALID_INPUT: { status: 400, error: 'invalid_request', message: 'The request was not accepted for this document.' },
  INVALID_UNIT_ID: { status: 400, error: 'invalid_request', message: 'The request was not accepted for this document.' },
  STORE_LIMIT_EXCEEDED: { status: 507, error: 'storage_limited', message: 'The document store is full.' },
  STORE_UNAVAILABLE: { status: 503, error: 'context_unavailable', message: 'The document store is temporarily unavailable.' },
  STORE_CORRUPT: { status: 503, error: 'context_unavailable', message: 'The document store is temporarily unavailable.' }
};

function contextFailure(error: unknown, fallback: { status: number; error: string; message: string }): { status: number; error: string; message: string } {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  return (code && Object.hasOwn(CONTEXT_ERRORS, code) ? CONTEXT_ERRORS[code] : undefined) ?? fallback;
}

const STATUS: Record<string, number> = { not_found: 404, session_ended: 409, capacity: 503, not_joined: 409, superseded: 409, storage_limited: 507, same_language: 409 };

interface Authed { sessionId: string; role: Role }

/**
 * Builds the HTTP + WebSocket server. No route reads tokens from URLs; every protected route
 * derives the role from the bearer capability and checks an explicit permission.
 */
export function createArbioStationServer(options: AppOptions): ArbioStationServer {
  const { controller } = options;
  const warn = options.warn ?? (() => undefined);
  const v2t = options.v2t ?? createV2TOrchestrator({
    allowLiveTriage: false,
    repository: controller.context.repository,
    warn
  });
  const policy: OriginPolicy = { allowedOrigins: new Set(options.allowedOrigins), allowedHosts: new Set(options.allowedHosts.map(h => h.toLowerCase())) };
  const general = new RateLimiter(600, 60_000);
  const creation = new RateLimiter(10, 60_000);
  const uploads = new RateLimiter(10, 60_000);
  const authFailures = new RateLimiter(30, 60_000);

  const app = express();
  app.disable('x-powered-by');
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
  const json16k = express.json({ limit: '16kb', strict: true, type: 'application/json' });
  const json64k = express.json({ limit: '64kb', strict: true, type: 'application/json' });
  app.use((req, res, next) => {
    if (/^\/api\/cases\/?$/.test(req.path)) {
      json64k(req, res, next);
      return;
    }
    json16k(req, res, next);
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 2, fieldSize: 1024, parts: 4, headerPairs: 50 },
    fileFilter: (_req, file, done) => done(null, file.mimetype === 'application/pdf')
  });

  const photoUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 2, fieldSize: 1024, parts: 4, headerPairs: 50 },
    fileFilter: (_req, file, done) => done(null, ALLOWED_IMAGE_MIME.has(file.mimetype))
  });

  function authorize(permission: Permission | null) {
    return (req: Request, res: Response, next: NextFunction): void => {
      const sessionId = req.params.id;
      const token = parseBearer(req.headers.authorization);
      const role = isSafeId(sessionId) && token ? controller.authenticate(sessionId, token) : null;
      if (!role || !isSafeId(sessionId)) {
        if (!authFailures.take(clientKey(req))) { res.status(429).json({ error: 'rate_limited' }); return; }
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      if (permission && !can(role, permission)) { res.status(403).json({ error: 'forbidden' }); return; }
      res.locals.auth = { sessionId, role } satisfies Authed;
      next();
    };
  }

  function authorizeStaff(minRole: 'human' | 'operator') {
    return (req: Request, res: Response, next: NextFunction): void => {
      const token = parseBearer(req.headers.authorization);
      if (!token) {
        if (!authFailures.take(clientKey(req))) { res.status(429).json({ error: 'rate_limited' }); return; }
        res.status(401).json({ error: 'unauthorized' });
        return;
      }

      const rawSessionHeader = req.headers['x-session-id'];
      const sessionHeaderCount = Array.isArray(req.rawHeaders)
        ? req.rawHeaders.filter((header, idx) => idx % 2 === 0 && header.toLowerCase() === 'x-session-id').length
        : 0;
      if (Array.isArray(rawSessionHeader) || sessionHeaderCount > 1) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      const headerSessionId = typeof rawSessionHeader === 'string' ? rawSessionHeader.trim() : undefined;

      let matchedSessionId: string | null = null;
      let matchedRole: Role | null = null;

      if (headerSessionId) {
        if (isSafeId(headerSessionId)) {
          const role = controller.authenticate(headerSessionId, token);
          if (role) {
            matchedSessionId = headerSessionId;
            matchedRole = role;
          }
        }
      } else {
        for (const rec of controller.store.all()) {
          const role = controller.authenticate(rec.id, token);
          if (role) {
            matchedSessionId = rec.id;
            matchedRole = role;
            break;
          }
        }
      }

      if (!matchedRole || !matchedSessionId) {
        if (!authFailures.take(clientKey(req))) { res.status(429).json({ error: 'rate_limited' }); return; }
        res.status(401).json({ error: 'unauthorized' });
        return;
      }

      if (matchedRole === 'guest' || (minRole === 'operator' && matchedRole !== 'operator')) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }

      res.locals.auth = { sessionId: matchedSessionId, role: matchedRole } satisfies Authed;
      next();
    };
  }

  const auth = (res: Response): Authed => res.locals.auth as Authed;

  /**
   * Document mutations change unit-wide context, so their authority ends with the session: a
   * capability of an ended (but not yet purged) session must not upload or change disclosure.
   * Read-only routes (snapshot, export, guidance, document list) stay available for review.
   *
   * Authority is judged at initiation: checked before the body is read and again immediately
   * before the repository call. A repository operation already in progress when the session ends
   * is not cancelled or rolled back (the repository has no such interface); it completes, is
   * reported to the caller and is still logged on the session record. An upload completed this
   * way stays unapproved/private, and approving it then requires an active session.
   */
  const sessionEnded = (res: Response): boolean => {
    if (controller.isActive(auth(res).sessionId)) return false;
    res.status(409).json({ error: 'session_ended' });
    return true;
  };
  const requireActive = (_req: Request, res: Response, next: NextFunction): void => {
    if (!sessionEnded(res)) next();
  };

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, providers: controller.providers.health() });
  });

  app.get('/api/units', (_req, res) => {
    const units = v2t.listUnitsCatalog().map(unit => ({
      unitId: unit.unitId,
      name: unit.name,
      city: unit.city,
      buildingId: unit.buildingId,
      buildingName: unit.buildingName,
      propertyName: unit.propertyName,
      aliases: unit.aliases
    }));
    res.json({ units });
  });

  app.post('/api/sessions', rateLimit(creation, 'create'), async (req, res) => {
    // Session creation is the only unauthenticated mutation: require an exact browser origin.
    if (req.headers.origin !== undefined && !originAllowed(req, policy, true)) { res.status(403).json({ error: 'origin_not_allowed' }); return; }
    // `guestToken` (from the guest app, INTEGRATION.md §4.1) is taken out before the strict schema;
    // it is verified against the Arbio API and kept in memory for this session only.
    const { guestToken: rawGuestToken, ...sessionBody } = (req.body ?? {}) as Record<string, unknown>;
    const guestToken = typeof rawGuestToken === 'string' && rawGuestToken.length >= 16 && rawGuestToken.length <= 4096 ? rawGuestToken : undefined;
    if (rawGuestToken !== undefined && !guestToken) { res.status(400).json({ error: 'invalid_request' }); return; }
    const parsed = createSessionSchema.safeParse(sessionBody);
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    if (parsed.data.reservationId !== undefined) {
      const stay = v2t.arbioOps.getStayStatus({ reservationId: parsed.data.reservationId }, 'staff');
      if (stay !== null) {
        const resolvedUnitId = parsed.data.unitId ? v2t.arbioOps.resolveUnitId(parsed.data.unitId) : null;
        if (!resolvedUnitId || stay.unitId !== resolvedUnitId) {
          res.status(400).json({ error: 'invalid_reservation' });
          return;
        }
      }
    }
    if (guestToken) {
      const bridge = v2t.arbioBridge;
      if (!bridge) { res.status(503).json({ error: 'arbio_api_not_configured' }); return; }
      const created = await controller.createSession(parsed.data);
      const linked = await bridge.attachGuestToken(created.session.id, guestToken);
      if (!linked) { await controller.end(created.session.id, 'system', 'invalid_guest_token').catch(() => undefined); res.status(401).json({ error: 'invalid_guest_token' }); return; }
      // Guest/operator split: the guest app gets only its own token and link, never human/operator ones.
      res.status(201).json({
        session: created.session,
        tokens: { guest: created.tokens.guest },
        links: { guest: created.links.guest },
        verification: 'verified'
      });
      return;
    }
    const created = await controller.createSession(parsed.data);
    res.status(201).json(created);
  });

  app.get('/api/sessions/:id', authorize(null), (_req, res) => {
    const { sessionId, role } = auth(res);
    res.json(controller.snapshot(sessionId, role));
  });

  app.post('/api/sessions/:id/mode', authorize('changeMode'), async (req, res) => {
    const parsed = modeBodySchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    await controller.setMode(sessionId, parsed.data.mode, role);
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
    res.json({ steps: v2t.getSessionTrace(auth(res).sessionId) });
  });

  app.get('/api/sessions/:id/documents', authorize('listDocuments'), async (_req, res) => {
    const record = controller.store.get(auth(res).sessionId)!;
    try {
      res.json({ documents: await controller.context.repository.list(record.unitId) });
    } catch {
      res.status(503).json({ error: 'context_unavailable' });
    }
  });

  app.post('/api/sessions/:id/documents', authorize('mutateDocuments'), requireActive, rateLimit(uploads, 'upload'), (req, res, next) => {
    upload.single('file')(req, res, error => {
      if (error) {
        const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
        res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'file_too_large' : 'invalid_upload' });
        return;
      }
      next();
    });
  }, async (req, res) => {
    const file = req.file;
    const title = titleSchema.safeParse(req.body?.title);
    if (!file || !title.success) { res.status(400).json({ error: 'invalid_upload' }); return; }
    const bytes = new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength);
    if (bytes.byteLength < 5 || Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') { res.status(400).json({ error: 'not_a_pdf' }); return; }
    // Re-checked after the (possibly slow) body upload, immediately before the mutation; from here
    // on the ingest runs to completion even if the session ends meanwhile (initiation-time authority).
    if (sessionEnded(res)) return;
    const record = controller.store.get(auth(res).sessionId)!;
    try {
      const document = await controller.context.repository.ingestPdf(bytes, { title: title.data, unitId: record.unitId });
      if (controller.store.get(record.id)) controller.store.logEvent(record.id, 'document_ingested', 'operator', { documentId: String(document.id).slice(0, 128), approved: document.approved });
      res.status(201).json(document);
    } catch (error) {
      const failure = contextFailure(error, { status: 422, error: 'ingest_failed', message: 'The PDF could not be ingested.' });
      res.status(failure.status).json({ error: failure.error, message: failure.message });
    }
  });

  app.post('/api/sessions/:id/documents/:documentId/approve', authorize('mutateDocuments'), requireActive, async (req, res) => {
    const documentId = req.params.documentId;
    if (typeof documentId !== 'string' || !DOCUMENT_ID.test(documentId) || documentId.includes('..')) { res.status(400).json({ error: 'invalid_request' }); return; }
    const body = approveBodySchema.safeParse(req.body ?? {});
    if (!body.success) { res.status(400).json({ error: 'invalid_request', message: 'Disclosure must be { maySpeak: boolean, mayDisplay: boolean }.' }); return; }
    const disclosure: DocumentDisclosure | undefined = 'maySpeak' in body.data
      ? { maySpeak: body.data.maySpeak, mayDisplay: body.data.mayDisplay }
      : body.data.disclosure ? { maySpeak: body.data.disclosure.maySpeak, mayDisplay: body.data.disclosure.mayDisplay } : undefined;
    const record = controller.store.get(auth(res).sessionId)!;
    try {
      // Absent disclosure: the repository keeps its staff-private default.
      const document = disclosure
        ? await controller.context.repository.approve(documentId, record.unitId, disclosure)
        : await controller.context.repository.approve(documentId, record.unitId);
      if (document.unitId !== record.unitId) { res.status(404).json({ error: 'not_found' }); return; }
      if (controller.store.get(record.id)) {
        controller.store.logEvent(record.id, 'document_approved', 'operator', {
          documentId, ...(disclosure ? { maySpeak: disclosure.maySpeak, mayDisplay: disclosure.mayDisplay } : { disclosure: 'default' })
        });
      }
      res.json(document);
    } catch (error) {
      const failure = contextFailure(error, { status: 404, error: 'not_found', message: 'Document not found for this unit.' });
      res.status(failure.status).json({ error: failure.error, message: failure.message });
    }
  });

  // ---- Voice-to-Ticket session-scoped draft, photo & submit routes ------------------------

  const broadcastUnitTickets = (unitId: string, reservationId?: string): void => {
    const canonical = v2t.arbioOps.resolveUnitId(unitId) ?? unitId;
    for (const rec of controller.store.all()) {
      if (rec.status !== 'active') continue;
      const recCanonical = v2t.arbioOps.resolveUnitId(rec.unitId) ?? rec.unitId;
      if (recCanonical !== canonical && rec.unitId !== unitId) continue;
      if (reservationId && rec.reservationId && rec.reservationId !== reservationId) continue;
      const views = v2t.getGuestTicketsForSession(rec.unitId, rec.reservationId);
      hub.ticketStatus(rec.id, views);
    }
  };

  app.get('/api/sessions/:id/case-draft', authorize(null), (_req, res) => {
    const { sessionId, role } = auth(res);
    const record = controller.store.get(sessionId)!;
    const draft = v2t.getOrCreateDraft(sessionId, record.unitId, record.reservationId);
    const tickets = v2t.getGuestTicketsForSession(record.unitId, record.reservationId);
    res.json({
      draft: role === 'guest' ? sanitizeDraftForGuest(draft) : draft,
      tickets
    });
  });

  app.post('/api/sessions/:id/case-draft', authorize(null), requireActive, (req, res) => {
    const parsed = updateCaseDraftBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const record = controller.store.get(sessionId)!;
    const facts = parsed.data.facts
      ? role === 'guest'
        ? parsed.data.facts.map(f => ({ ...f, source: 'guest-said' as const }))
        : parsed.data.facts
      : undefined;
    const draft = v2t.updateDraft({
      sessionId,
      unitId: record.unitId,
      reservationId: record.reservationId,
      ...(parsed.data.summary !== undefined ? { summary: parsed.data.summary } : {}),
      ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
      ...(facts !== undefined ? { facts } : {}),
      ...(parsed.data.replaceFacts !== undefined ? { replaceFacts: parsed.data.replaceFacts } : {}),
      ...(parsed.data.attemptedSteps !== undefined ? { attemptedSteps: parsed.data.attemptedSteps } : {}),
      ...(parsed.data.readyToSubmit !== undefined ? { readyToSubmit: parsed.data.readyToSubmit } : {})
    });
    res.json({
      draft: role === 'guest' ? sanitizeDraftForGuest(draft) : draft
    });
  });

  app.post('/api/sessions/:id/case-photo', authorize(null), requireActive, rateLimit(uploads, 'upload'), (req, res, next) => {
    photoUpload.single('file')(req, res, error => {
      if (error) {
        const tooLarge = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
        res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'file_too_large' : 'invalid_upload' });
        return;
      }
      next();
    });
  }, async (req, res) => {
    const file = req.file;
    if (!file || !ALLOWED_IMAGE_MIME.has(file.mimetype)) {
      res.status(400).json({ error: 'invalid_image' });
      return;
    }
    const bytes = new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength);
    if (!hasValidImageMagicBytes(bytes, file.mimetype)) {
      res.status(400).json({ error: 'invalid_image' });
      return;
    }
    if (sessionEnded(res)) return;
    const rawCaption = typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 500) : '';
    const caption = rawCaption.length > 0 ? rawCaption : 'Guest uploaded photo';
    const { sessionId, role } = auth(res);
    const record = controller.store.get(sessionId)!;
    const { draft, photo } = await v2t.addPhoto({
      sessionId,
      unitId: record.unitId,
      reservationId: record.reservationId,
      caption,
      mimeType: file.mimetype,
      bytes
    });
    if (role === 'guest') {
      res.status(201).json({
        draft: sanitizeDraftForGuest(draft),
        photo: { id: photo.id, caption: photo.caption }
      });
      return;
    }
    res.status(201).json({ draft, photo });
  });

  app.post('/api/sessions/:id/case-submit', authorize(null), requireActive, async (req, res) => {
    const parsed = submitCaseBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const record = controller.store.get(sessionId)!;
    const transcript: TranscriptTurn[] = record.transcript
      .filter(item => item.final && !item.supersededBy && item.kind !== 'notice' && item.kind !== 'translation')
      .map(item => ({
        id: item.id,
        speaker:
          item.role === 'guest'
            ? 'guest'
            : item.role === 'arbio-station'
              ? 'arbio-station'
              : item.role === 'human'
                ? 'staff'
                : 'system',
        text: item.text,
        timestamp: item.timestamp
      }));

    const facts = parsed.data.facts
      ? role === 'guest'
        ? parsed.data.facts.map(f => ({ ...f, source: 'guest-said' as const }))
        : parsed.data.facts
      : undefined;

    const submitted = await v2t.submitDraft({
      sessionId,
      unitId: record.unitId,
      reservationId: record.reservationId,
      language: record.language,
      transcript,
      ...(parsed.data.summary !== undefined ? { summary: parsed.data.summary } : {}),
      ...(parsed.data.category !== undefined ? { category: parsed.data.category } : {}),
      ...(facts !== undefined ? { facts } : {}),
      ...(parsed.data.replaceFacts !== undefined ? { replaceFacts: parsed.data.replaceFacts } : {}),
      ...(parsed.data.attemptedSteps !== undefined ? { attemptedSteps: parsed.data.attemptedSteps } : {}),
      ...(role !== 'guest' && parsed.data.situationId !== undefined ? { situationId: parsed.data.situationId } : {}),
      ...(role !== 'guest' && parsed.data.estimatedCostEur !== undefined ? { estimatedCostEur: parsed.data.estimatedCostEur } : {})
    });

    if (role === 'guest') {
      res.status(201).json({
        draft: sanitizeDraftForGuest(submitted.draft),
        guestTicket: submitted.guestTicket
      });
      return;
    }

    res.status(201).json({
      draft: submitted.draft,
      ticket: submitted.ticket,
      guestTicket: submitted.guestTicket
    });
  });

  // ---- Staff-only Ticketing, Proactive Scanning, Replay & KB Write-Back routes ------------

  const isSafeTicketParam = (value: unknown): value is string =>
    typeof value === 'string' && DOCUMENT_ID.test(value) && !value.includes('..');

  app.get('/api/tickets', authorizeStaff('human'), (req, res) => {
    const filter: TicketListFilter = {};
    if (typeof req.query.status === 'string') {
      const parsedStatus = ticketStatusSchema.safeParse(req.query.status);
      if (parsedStatus.success) filter.status = parsedStatus.data;
    }
    if (typeof req.query.urgency === 'string') {
      const parsedUrgency = urgencyLevelSchema.safeParse(req.query.urgency);
      if (parsedUrgency.success) filter.urgency = parsedUrgency.data;
    }
    if (typeof req.query.team === 'string') {
      const parsedTeam = teamSchema.safeParse(req.query.team);
      if (parsedTeam.success) filter.team = parsedTeam.data;
    }
    if (typeof req.query.subTicketTeam === 'string') {
      const parsedSubTeam = teamSchema.safeParse(req.query.subTicketTeam);
      if (parsedSubTeam.success) filter.subTicketTeam = parsedSubTeam.data;
    }
    if (typeof req.query.unitId === 'string' && req.query.unitId.trim()) {
      filter.unitId = req.query.unitId.trim();
    }
    if (typeof req.query.city === 'string' && req.query.city.trim()) {
      filter.city = req.query.city.trim();
    }
    if (typeof req.query.situationId === 'string' && req.query.situationId.trim()) {
      filter.situationId = req.query.situationId.trim();
    }
    if (req.query.openOnly === 'true') {
      filter.openOnly = true;
    }
    res.json({
      tickets: v2t.tickets.listTickets(filter),
      kbDrafts: v2t.tickets.listKbDrafts()
    });
  });

  app.get('/api/tickets/:ticketId', authorizeStaff('human'), (req, res) => {
    const ticketId = req.params.ticketId;
    if (!isSafeTicketParam(ticketId)) { res.status(400).json({ error: 'invalid_request' }); return; }
    const ticket = v2t.tickets.getTicket(ticketId);
    if (!ticket) { res.status(404).json({ error: 'not_found' }); return; }
    res.json({ ticket });
  });

  app.post('/api/cases', authorizeStaff('human'), requireActive, (req, res) => {
    const parsed = caseIntakePayloadSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const ingested = v2t.tickets.ingestCase(parsed.data);
    broadcastUnitTickets(ingested.ticket.unitId, ingested.ticket.reservationId);
    res.status(201).json({
      ticket: ingested.ticket,
      created: ingested.created,
      deduplicated: ingested.deduplicated
    });
  });

  app.post('/api/tickets/:ticketId/actions/:actionId/approve', authorizeStaff('human'), requireActive, (req, res) => {
    if (v2t.arbioBridge) { res.status(409).json({ error: 'decided_in_staff_inbox', message: 'The Arbio API is the system of record: staff decide in the staff inbox (apps/web /staff). This console is read-only.' }); return; }
    const { ticketId, actionId } = req.params;
    if (!isSafeTicketParam(ticketId) || !isSafeTicketParam(actionId)) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const parsed = approveActionBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const result = v2t.tickets.approveAction(ticketId, actionId, {
      actor: `staff:${role}`,
      ...(parsed.data.editedDraft !== undefined ? { editedDraft: parsed.data.editedDraft } : {}),
      ...(parsed.data.subTicketId !== undefined ? { subTicketId: parsed.data.subTicketId } : {})
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Approve Action',
      `${role} approved ${result.action.type} on ${ticketId}${
        result.unblockedSubTicketIds.length > 0
          ? ` — unblocked ${result.unblockedSubTicketIds.length} baby ticket(s)`
          : ''
      }`,
      'ok',
      {
        ticketId,
        actionId,
        actor: `staff:${role}`,
        ...(parsed.data.subTicketId ? { subTicketId: parsed.data.subTicketId } : {}),
        editedDraft: Boolean(parsed.data.editedDraft)
      },
      {
        actionType: result.action.type,
        actionStatus: result.action.status,
        label: result.action.label,
        unblockedSubTicketIds: result.unblockedSubTicketIds
      }
    );
    broadcastUnitTickets(result.ticket.unitId, result.ticket.reservationId);
    res.json({
      ticket: result.ticket,
      action: result.action,
      unblockedSubTicketIds: result.unblockedSubTicketIds
    });
  });

  app.post('/api/tickets/:ticketId/actions/:actionId/reject', authorizeStaff('human'), requireActive, (req, res) => {
    if (v2t.arbioBridge) { res.status(409).json({ error: 'decided_in_staff_inbox', message: 'The Arbio API is the system of record: staff decide in the staff inbox (apps/web /staff). This console is read-only.' }); return; }
    const { ticketId, actionId } = req.params;
    if (!isSafeTicketParam(ticketId) || !isSafeTicketParam(actionId)) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const parsed = rejectActionBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const result = v2t.tickets.rejectAction(ticketId, actionId, {
      actor: `staff:${role}`,
      ...(parsed.data.reason !== undefined ? { reason: parsed.data.reason } : {}),
      ...(parsed.data.subTicketId !== undefined ? { subTicketId: parsed.data.subTicketId } : {})
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Reject Action',
      `${role} rejected ${result.action.type} on ${ticketId}${parsed.data.reason ? `: ${parsed.data.reason}` : ''}`,
      'warning',
      {
        ticketId,
        actionId,
        actor: `staff:${role}`,
        ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
        ...(parsed.data.subTicketId ? { subTicketId: parsed.data.subTicketId } : {})
      },
      {
        actionType: result.action.type,
        actionStatus: result.action.status,
        label: result.action.label
      }
    );
    res.json({
      ticket: result.ticket,
      action: result.action
    });
  });

  app.post('/api/tickets/:ticketId/subtickets/:subTicketId/status', authorizeStaff('human'), requireActive, (req, res) => {
    if (v2t.arbioBridge) { res.status(409).json({ error: 'decided_in_staff_inbox', message: 'The Arbio API is the system of record: staff decide in the staff inbox (apps/web /staff). This console is read-only.' }); return; }
    const { ticketId, subTicketId } = req.params;
    if (!isSafeTicketParam(ticketId) || !isSafeTicketParam(subTicketId)) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const parsed = updateSubTicketBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    if (parsed.data.forceUnblock === true && role !== 'operator') {
      res.status(403).json({ error: 'forbidden' });
      return;
    }
    const result = v2t.tickets.updateSubTicket(ticketId, subTicketId, {
      actor: `staff:${role}`,
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
      ...(parsed.data.owner !== undefined ? { owner: parsed.data.owner } : {}),
      ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {}),
      ...(parsed.data.waitingOn !== undefined ? { waitingOn: parsed.data.waitingOn } : {}),
      ...(parsed.data.forceUnblock !== undefined ? { forceUnblock: parsed.data.forceUnblock } : {})
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Baby Ticket Status Update',
      `${role} updated ${result.subTicket.team} (${subTicketId}) → ${result.subTicket.status}${
        result.unblockedSubTicketIds.length > 0 ? ` · unblocked ${result.unblockedSubTicketIds.length}` : ''
      }`,
      'ok',
      {
        ticketId,
        subTicketId,
        actor: `staff:${role}`,
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
        ...(parsed.data.owner ? { owner: parsed.data.owner } : {}),
        ...(parsed.data.forceUnblock ? { forceUnblock: true } : {})
      },
      {
        team: result.subTicket.team,
        status: result.subTicket.status,
        ...(result.subTicket.owner ? { owner: result.subTicket.owner } : {}),
        unblockedSubTicketIds: result.unblockedSubTicketIds
      }
    );
    broadcastUnitTickets(result.ticket.unitId, result.ticket.reservationId);
    res.json({
      ticket: result.ticket,
      subTicket: result.subTicket,
      unblockedSubTicketIds: result.unblockedSubTicketIds
    });
  });

  app.post('/api/tickets/:ticketId/resolve', authorizeStaff('human'), requireActive, async (req, res) => {
    if (v2t.arbioBridge) { res.status(409).json({ error: 'decided_in_staff_inbox', message: 'The Arbio API is the system of record: staff decide in the staff inbox (apps/web /staff). This console is read-only.' }); return; }
    const ticketId = req.params.ticketId;
    if (!isSafeTicketParam(ticketId)) { res.status(400).json({ error: 'invalid_request' }); return; }
    const parsed = resolveTicketBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const result = await v2t.tickets.resolveTicket(ticketId, {
      actor: `staff:${role}`,
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
      ...(parsed.data.resolutionSummary !== undefined ? { resolutionSummary: parsed.data.resolutionSummary } : {}),
      ...(parsed.data.guestMessage !== undefined ? { guestMessage: parsed.data.guestMessage } : {}),
      ...(parsed.data.autoDraftKb !== undefined ? { autoDraftKb: parsed.data.autoDraftKb } : {}),
      ...(parsed.data.kbProposal !== undefined ? { kbProposal: parsed.data.kbProposal } : {})
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Resolve Ticket & KB Quality Gate',
      result.kbDraft
        ? `${role} marked ${ticketId} ${result.ticket.status} · KB draft ${result.kbDraft.id} (passed=${result.kbDraft.qualityGate.passed}, piiClean=${result.kbDraft.qualityGate.piiClean})`
        : `${role} marked ${ticketId} ${result.ticket.status}`,
      result.kbDraft && !result.kbDraft.qualityGate.passed ? 'warning' : 'ok',
      {
        ticketId,
        actor: `staff:${role}`,
        requestedStatus: parsed.data.status ?? 'resolved',
        autoDraftKb: Boolean(parsed.data.autoDraftKb),
        hasKbProposal: Boolean(parsed.data.kbProposal)
      },
      {
        ticketId: result.ticket.id,
        status: result.ticket.status,
        ...(result.kbDraft
          ? {
              kbDraftId: result.kbDraft.id,
              kbStatus: result.kbDraft.status,
              passed: result.kbDraft.qualityGate.passed,
              piiClean: result.kbDraft.qualityGate.piiClean,
              contradictionFree: result.kbDraft.qualityGate.contradictionFree,
              confidence: result.kbDraft.qualityGate.confidence
            }
          : {})
      }
    );
    broadcastUnitTickets(result.ticket.unitId, result.ticket.reservationId);
    res.json({
      ticket: result.ticket,
      ...(result.kbDraft ? { kbDraft: result.kbDraft } : {})
    });
  });

  app.post('/api/tickets/:ticketId/replay', authorizeStaff('human'), requireActive, (req, res) => {
    if (v2t.arbioBridge) { res.status(409).json({ error: 'decided_in_staff_inbox', message: 'The Arbio API is the system of record: staff decide in the staff inbox (apps/web /staff). This console is read-only.' }); return; }
    const ticketId = req.params.ticketId;
    if (!isSafeTicketParam(ticketId)) { res.status(400).json({ error: 'invalid_request' }); return; }
    const parsed = replayTicketBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const customText = parsed.data.eventText ?? parsed.data.customText;
    const result = v2t.replayTicketSituationEvent(ticketId, {
      ...(parsed.data.situationId !== undefined ? { situationId: parsed.data.situationId } : {}),
      ...(parsed.data.eventIndex !== undefined ? { eventIndex: parsed.data.eventIndex } : {}),
      ...(customText !== undefined ? { customText } : {}),
      actor: `staff:${role}`
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Situation Event Replay',
      result.replayedEvent
        ? `Replayed event onto ${ticketId} (${result.remainingEvents} remaining)`
        : `No remaining situation events to replay on ${ticketId}`,
      result.replayedEvent ? 'ok' : 'warning',
      {
        ticketId,
        actor: `staff:${role}`,
        ...(parsed.data.situationId ? { situationId: parsed.data.situationId } : {}),
        ...(parsed.data.eventIndex !== undefined ? { eventIndex: parsed.data.eventIndex } : {})
      },
      {
        ticketId: result.ticket.id,
        replayedEvent: result.replayedEvent?.text ?? '',
        remainingEvents: result.remainingEvents,
        replayedEventCount: result.ticket.replayedEventCount ?? 0
      }
    );
    broadcastUnitTickets(result.ticket.unitId, result.ticket.reservationId);
    res.json({
      ticket: result.ticket,
      replayedEvent: result.replayedEvent?.text ?? '',
      remainingEvents: result.remainingEvents
    });
  });

  app.post('/api/proactive/scan', authorizeStaff('human'), (_req, res) => {
    const { sessionId, role } = auth(res);
    const signals = v2t.arbioOps.scanProactiveSignals();
    v2t.emitHumanActionTrace(
      sessionId,
      'Proactive Signal Scan',
      `Detected ${signals.length} proactive anomaly signal(s) across Arbio portfolio`,
      signals.length > 0 ? 'warning' : 'ok',
      { actor: `staff:${role}` },
      {
        signalCount: signals.length,
        signals: signals.map(s => ({
          id: s.id,
          kind: s.kind,
          severity: s.severity,
          unitId: s.unitId,
          ...(s.situationId ? { situationId: s.situationId } : {}),
          suggestedTeam: s.suggestedTeam
        }))
      }
    );
    res.json({ signals });
  });

  app.post('/api/proactive/trigger', authorizeStaff('human'), requireActive, async (req, res) => {
    const parsed = proactiveTriggerBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const result = await v2t.triggerProactiveOrSituation({
      sessionId,
      ...(parsed.data.signalId !== undefined ? { signalId: parsed.data.signalId } : {}),
      ...(parsed.data.situationId !== undefined ? { situationId: parsed.data.situationId } : {})
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Proactive / Situation Trigger',
      `${role} triggered ${parsed.data.situationId ?? parsed.data.signalId ?? 'scenario'} → ${result.ticket.id} (${result.ticket.urgency.level})`,
      'ok',
      {
        actor: `staff:${role}`,
        ...(parsed.data.signalId ? { signalId: parsed.data.signalId } : {}),
        ...(parsed.data.situationId ? { situationId: parsed.data.situationId } : {})
      },
      {
        ticketId: result.ticket.id,
        created: result.created,
        deduplicated: result.deduplicated,
        ...(result.ticket.situationId ? { situationId: result.ticket.situationId } : {}),
        urgency: result.ticket.urgency.level
      }
    );
    broadcastUnitTickets(result.ticket.unitId, result.ticket.reservationId);
    res.status(201).json({
      ticket: result.ticket,
      created: result.created,
      deduplicated: result.deduplicated
    });
  });

  app.get('/api/kb-drafts', authorizeStaff('human'), (req, res) => {
    const rawStatus = typeof req.query.status === 'string' ? req.query.status : undefined;
    const status =
      rawStatus === 'pending-approval' || rawStatus === 'approved' || rawStatus === 'rejected'
        ? rawStatus
        : undefined;
    res.json({ kbDrafts: v2t.tickets.listKbDrafts(status) });
  });

  app.post('/api/kb-drafts/:draftId/approve', authorizeStaff('operator'), requireActive, (req, res) => {
    const draftId = req.params.draftId;
    if (!isSafeTicketParam(draftId)) { res.status(400).json({ error: 'invalid_request' }); return; }
    const parsed = kbApproveBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const kbDraft = v2t.tickets.approveKbDraft(draftId, `staff:${role}`, {
      ...(parsed.data.forceAllowNonPiiGateFailure !== undefined
        ? { forceAllowNonPiiGateFailure: parsed.data.forceAllowNonPiiGateFailure }
        : {})
    });
    v2t.emitHumanActionTrace(
      sessionId,
      'Operator KB Draft Approval',
      `${role} approved KB draft ${draftId} for ${kbDraft.targetLayer} layer (${kbDraft.unitId})`,
      'ok',
      {
        draftId,
        actor: `staff:${role}`,
        ...(parsed.data.forceAllowNonPiiGateFailure ? { forceAllowNonPiiGateFailure: true } : {})
      },
      {
        draftId: kbDraft.id,
        status: kbDraft.status,
        targetLayer: kbDraft.targetLayer,
        piiClean: kbDraft.qualityGate.piiClean,
        passed: kbDraft.qualityGate.passed
      }
    );
    res.json({ kbDraft });
  });

  app.post('/api/kb-drafts/:draftId/reject', authorizeStaff('operator'), requireActive, (req, res) => {
    const draftId = req.params.draftId;
    if (!isSafeTicketParam(draftId)) { res.status(400).json({ error: 'invalid_request' }); return; }
    const parsed = kbRejectBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
    const { sessionId, role } = auth(res);
    const kbDraft = v2t.tickets.rejectKbDraft(draftId, `staff:${role}`, parsed.data.reason);
    v2t.emitHumanActionTrace(
      sessionId,
      'Operator KB Draft Rejection',
      `${role} rejected KB draft ${draftId}${parsed.data.reason ? `: ${parsed.data.reason}` : ''}`,
      'warning',
      {
        draftId,
        actor: `staff:${role}`,
        ...(parsed.data.reason ? { reason: parsed.data.reason } : {})
      },
      {
        draftId: kbDraft.id,
        status: kbDraft.status,
        targetLayer: kbDraft.targetLayer
      }
    );
    res.json({ kbDraft });
  });

  app.get('/api/situations', authorizeStaff('human'), (req, res) => {
    const unitId = typeof req.query.unitId === 'string' && req.query.unitId.trim() ? req.query.unitId.trim() : undefined;
    const situations = v2t.arbioOps.getSituations(unitId).map(s => ({
      id: s.id,
      title: s.title,
      whatIsGoingOn: s.whatIsGoingOn,
      whatCanStillHappenCount: s.whatCanStillHappen.length,
      unitIds: s.refs.unitResourceIds ?? [],
      refs: s.refs,
      whatCanStillHappen: s.whatCanStillHappen
    }));
    res.json({ situations });
  });

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'not_found' }); });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof SessionError) { res.status(STATUS[error.code] ?? 400).json({ error: error.code }); return; }
    if (error instanceof TicketError) { res.status(error.httpStatus).json({ error: error.code.toLowerCase(), message: error.message }); return; }
    const status = typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' ? error.status : 500;
    if (status === 413) { res.status(413).json({ error: 'payload_too_large' }); return; }
    if (status >= 400 && status < 500) { res.status(status).json({ error: 'invalid_request' }); return; }
    warn('Unhandled request error.');
    res.status(500).json({ error: 'internal' });
  });

  const server = createServer(app);
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  const unsubscribeTrace = controller.subscribe({
    snapshotChanged: () => undefined,
    guidance: () => undefined,
    audio: () => undefined,
    stopped: () => undefined,
    trace: (sessionId, step) => {
      v2t.recordTraceStep(step);
      if (step.stage === 'speech') {
        const rec = controller.store.get(sessionId);
        const inputObj = typeof step.input === 'object' && step.input !== null ? (step.input as Record<string, unknown>) : undefined;
        const outputObj = typeof step.output === 'object' && step.output !== null ? (step.output as Record<string, unknown>) : undefined;
        if (rec && inputObj?.['role'] === 'guest' && typeof outputObj?.['text'] === 'string' && outputObj['text'].trim().length > 0) {
          v2t.observeGuestSpeech(sessionId, rec.unitId, rec.reservationId, outputObj['text'], rec.language);
        }
      }
    }
  });
  const hub = new SocketHub({ controller, policy, warn, ...(options.authTimeoutMs ? { authTimeoutMs: options.authTimeoutMs } : {}), ...(options.pacingClock ? { pacingClock: options.pacingClock } : {}) });
  v2t.setBroadcasters({
    onDraftChanged: (sessionId, draft) => hub.caseDraft(sessionId, draft),
    onTicketStatusChanged: (sessionId, tickets) => hub.ticketStatus(sessionId, tickets),
    onTraceStep: (sessionId, step) => hub.trace(sessionId, step)
  });
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));

  let closing: Promise<void> | null = null;
  return {
    server, hub,
    close: () => {
      closing ??= (async () => {
        unsubscribeTrace();
        v2t.dispose?.();
        hub.shutdown();
        await controller.shutdown();
        await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
      })();
      return closing;
    }
  };
}
