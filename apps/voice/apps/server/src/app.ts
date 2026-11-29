import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import {
  createSessionSchema,
  modeSchema,
  unitIdParamSchema,
  type DocumentDisclosure,
  type Role
} from '@arbio-station/voice-contracts';
import { resolveCanonicalUnitId } from '@arbio-station/context';
import { can, isSafeId, parseBearer, randomId, SessionError, type Permission, type SessionController } from '@arbio-station/core';
import { clientKey, hostGuard, originAllowed, originGuard, rateLimit, RateLimiter, type OriginPolicy } from './guards';
import { type PacingClock, SocketHub } from './socket';
import type { CentralRelay } from './central/relay';
import type { VonageAudioBridge } from './vonage-audio-bridge';

export interface AppOptions {
  controller: SessionController;
  allowedOrigins: string[];
  allowedHosts: string[];
  authTimeoutMs?: number;
  /** Snapshot pacing time source (tests only; default: wall clock). */
  pacingClock?: PacingClock;
  warn?: (message: string) => void;
  /** Central conversations relay. Required when a session is created with a guest token. */
  central?: CentralRelay;
  /** Optional bearer secret allowing operator session creation when `central` is configured. */
  operatorToken?: string;
  /** Optional feature-flagged Vonage Video Audio Connector bidirectional PCM16 bridge. */
  vonageAudioBridge?: VonageAudioBridge;
}

export interface ArbioStationServer {
  server: Server;
  hub: SocketHub;
  close(): Promise<void>;
}

const MAX_PDF_BYTES = 10 * 1024 * 1024;
const DOCUMENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const titleSchema = z.string().trim().min(1).max(200);
const modeBodySchema = z.object({ mode: modeSchema }).strict();
const disclosureSchema = z.object({ maySpeak: z.boolean(), mayDisplay: z.boolean() }).strict() satisfies z.ZodType<DocumentDisclosure>;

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

function matchesOperatorToken(header: unknown, expected: string | undefined): boolean {
  if (!expected || typeof header !== 'string' || header.length > 4096) return false;
  const match = /^Bearer (\S+)$/.exec(header.trim());
  const presented = match?.[1];
  if (!presented) return false;
  const left = createHash('sha256').update(presented, 'utf8').digest();
  const right = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(left, right);
}

interface Authed { sessionId: string; role: Role }

/**
 * Builds the HTTP + WebSocket server. Voice is an interface: this shell owns session/media
 * transport and local document presentation only. There are no ticket, triage, proactive or KB
 * mutation routes here; guest-token sessions are linked to the central conversations API and all
 * final guest turns are forwarded there.
 */
export function createArbioStationServer(options: AppOptions): ArbioStationServer {
  const { controller } = options;
  const warn = options.warn ?? (() => undefined);
  const central = options.central;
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
  app.use(express.json({ limit: '16kb', strict: true, type: 'application/json' }));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 2, fieldSize: 1024, parts: 4, headerPairs: 50 },
    fileFilter: (_req, file, done) => done(null, file.mimetype === 'application/pdf')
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

  const auth = (res: Response): Authed => res.locals.auth as Authed;

  /**
   * Document mutations change unit-wide context, so their authority ends with the session: a
   * capability of an ended (but not yet purged) session must not upload or change disclosure.
   * Read-only routes (snapshot, export, guidance, document list) stay available for review.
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

  app.post('/api/sessions', rateLimit(creation, 'create'), async (req, res) => {
    // Session creation requires an exact browser origin whenever Origin is present.
    if (req.headers.origin !== undefined && !originAllowed(req, policy, true)) { res.status(403).json({ error: 'origin_not_allowed' }); return; }
    // `guestToken` is taken from body (or Authorization: Bearer header when no operatorToken is configured);
    // it is never logged or stored by voice.
    const { guestToken: rawBodyToken, ...rawSessionBody } = (req.body ?? {}) as Record<string, unknown>;
    const expectedOperatorToken = central
      ? (options.operatorToken ?? process.env.VOICE_OPERATOR_TOKEN)?.trim() || undefined
      : undefined;
    const isOperatorAuthed = central ? matchesOperatorToken(req.headers.authorization, expectedOperatorToken) : false;

    let rawGuestToken: unknown = rawBodyToken;
    if (
      rawGuestToken === undefined &&
      central &&
      !isOperatorAuthed &&
      !expectedOperatorToken &&
      typeof req.headers.authorization === 'string' &&
      req.headers.authorization.length <= 4096
    ) {
      const bearerMatch = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization.trim());
      if (bearerMatch?.[1]) {
        rawGuestToken = bearerMatch[1];
      }
    }

    const guestTokenMissingOrEmpty =
      rawGuestToken === undefined ||
      rawGuestToken === null ||
      (typeof rawGuestToken === 'string' && rawGuestToken.trim().length === 0);

    if (guestTokenMissingOrEmpty) {
      if (central) {
        if (!isOperatorAuthed) {
          if (!authFailures.take(clientKey(req))) { res.status(429).json({ error: 'rate_limited' }); return; }
          res.status(401).json({ error: 'unauthorized' });
          return;
        }
      } else if (rawBodyToken !== undefined) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
    }

    const guestToken =
      !guestTokenMissingOrEmpty &&
      typeof rawGuestToken === 'string' &&
      rawGuestToken.length <= 4096 &&
      !/[\r\n\0]/.test(rawGuestToken.trim()) &&
      (central ? true : rawGuestToken.trim().length >= 16)
        ? rawGuestToken.trim()
        : undefined;

    if (!guestTokenMissingOrEmpty && !guestToken) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const sessionBody: Record<string, unknown> = { ...rawSessionBody };
    if (guestToken && typeof sessionBody.unitId === 'string' && !unitIdParamSchema.safeParse(sessionBody.unitId).success) {
      // Guest portal may pass a human-readable unit display name alongside a bearer token;
      // central credential scope is authoritative, so strip non-slug display labels unless path-traversal-like.
      if (sessionBody.unitId.includes('..') || sessionBody.unitId.includes('/') || sessionBody.unitId.includes('\\')) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      delete sessionBody.unitId;
    }

    const parsed = createSessionSchema.safeParse(sessionBody);
    if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }

    if (guestToken) {
      if (!central) {
        res.status(503).json({ error: 'arbio_api_not_configured' });
        return;
      }
      const sessionId = randomId('ses');
      const attached = await central.attach(sessionId, guestToken, {
        language: parsed.data.language,
        channel: 'voice',
        ...(parsed.data.conversationId !== undefined ? { conversationId: parsed.data.conversationId } : {})
      });
      if (attached.status !== 'linked') {
        if (attached.status === 'rejected' && !authFailures.take(clientKey(req))) {
          res.status(429).json({ error: 'rate_limited' });
          return;
        }
        res.status(attached.status === 'rejected' ? 401 : 503).json({
          error: attached.status === 'rejected' ? 'invalid_guest_token' : 'central_unavailable'
        });
        return;
      }
      // Scope comes strictly from central's verified conversation scope, never from the request body or config.unitId ('kastanienhof-3b').
      const resolvedUnitId =
        attached.unitId && unitIdParamSchema.safeParse(attached.unitId).success
          ? resolveCanonicalUnitId(attached.unitId)
          : 'unverified-stay';
      let created;
      try {
        created = await controller.createSession({
          id: sessionId,
          language: parsed.data.language,
          humanLanguage: parsed.data.humanLanguage,
          transport: parsed.data.transport,
          unitId: resolvedUnitId,
          ...(attached.reservationId ? { reservationId: attached.reservationId } : {}),
        });
      } catch (error) {
        await central.detach(sessionId, 'error').catch(() => undefined);
        throw error;
      }
      const guestSession = controller.snapshot(created.session.id, 'guest');
      const createdRecord = controller.store.get(created.session.id);
      if (options.vonageAudioBridge && createdRecord?.transport === 'vonage' && createdRecord.vonageSessionId) {
        void options.vonageAudioBridge.connectRoom(created.session.id, createdRecord.vonageSessionId);
      }
      // Guest/operator split: the guest app gets only its own token and link, never human/operator ones.
      res.status(201).json({
        session: guestSession,
        tokens: { guest: created.tokens.guest },
        links: { guest: created.links.guest },
        verification: 'verified',
        conversationId: attached.conversationId
      });
      return;
    }

    const created = await controller.createSession({
      ...parsed.data,
      ...(parsed.data.unitId !== undefined ? { unitId: resolveCanonicalUnitId(parsed.data.unitId) } : {})
    });
    const createdRecord = controller.store.get(created.session.id);
    if (options.vonageAudioBridge && createdRecord?.transport === 'vonage' && createdRecord.vonageSessionId) {
      void options.vonageAudioBridge.connectRoom(created.session.id, createdRecord.vonageSessionId);
    }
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
    central?.setLanguage(sessionId, controller.store.get(sessionId)?.language ?? 'en');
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
    // Re-checked after the (possibly slow) body upload, immediately before the mutation.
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

  /**
   * The golden-path bridge. Core deliberately has no central dependency: it emits a speech trace
   * when a guest original becomes final (typed, Gemini input transcription or Gradium STT). The
   * voice server forwards exactly that raw final turn to central. Partial turns never leave voice.
   */
  const unsubscribe = controller.subscribe({
    snapshotChanged: sessionId => {
      if (!central?.linked(sessionId)) return;
      if (!controller.isActive(sessionId)) void central.detach(sessionId, 'completed').catch(() => undefined);
    },
    guidance: () => undefined,
    audio: () => undefined,
    stopped: () => undefined,
    trace: (sessionId, step) => {
      if (!central?.linked(sessionId) || step.stage !== 'speech') return;
      const input = typeof step.input === 'object' && step.input !== null ? step.input as Record<string, unknown> : undefined;
      const output = typeof step.output === 'object' && step.output !== null ? step.output as Record<string, unknown> : undefined;
      const rawText = output?.['text'];
      const text = typeof rawText === 'string' ? rawText.trim() : '';
      if (!text || input?.['role'] !== 'guest' || input?.['kind'] !== 'original') return;
      const rawLanguage = input?.['language'];
      const language = typeof rawLanguage === 'string' ? rawLanguage : controller.store.get(sessionId)?.language ?? 'en';
      const rawEpoch = input?.['modeEpoch'];
      const epoch = typeof rawEpoch === 'number' ? rawEpoch : undefined;
      void central.guestTurn(sessionId, {
        text,
        language,
        ...(typeof step.provider === 'string' && step.provider ? { provider: step.provider } : {}),
        ...(epoch !== undefined ? { epoch } : {})
      }).catch(() => undefined);
    }
  });

  const hub = new SocketHub({ controller, policy, warn, ...(options.authTimeoutMs ? { authTimeoutMs: options.authTimeoutMs } : {}), ...(options.pacingClock ? { pacingClock: options.pacingClock } : {}) });
  const vonageBridge = options.vonageAudioBridge;
  server.on('upgrade', (req, socket, head) => {
    if (vonageBridge?.matchesPath(req.url)) {
      vonageBridge.handleUpgrade(req, socket, head);
      return;
    }
    hub.handleUpgrade(req, socket, head);
  });

  let closing: Promise<void> | null = null;
  return {
    server, hub,
    close: () => {
      closing ??= (async () => {
        unsubscribe();
        vonageBridge?.shutdown();
        hub.shutdown();
        if (central) await central.shutdown().catch(() => undefined);
        await controller.shutdown();
        await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
      })();
      return closing;
    }
  };
}
