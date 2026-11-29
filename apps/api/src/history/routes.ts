import { createHash } from 'node:crypto';
import {
  CreateFeedbackRequestSchema,
  FeedbackPageSchema,
  FeedbackSchema,
  HistoricalConversationHitPageSchema,
  HistoricalResolutionHitPageSchema,
  type ProblemCategory,
} from '@arbio-station/contracts';
import type { Router } from 'express';
import type { AppDeps } from '../app.js';
import { contractOf, parseOperationQuery, route } from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { caseAnchorsFrom } from '../composition.js';
import {
  type AccessSecretCipher,
  accessSecretCipherFromEnv,
  createAccessSecretCipher,
} from '../db/access-secrets.js';
import { parseBody, sendPage } from '../http/index.js';
import { op, v1Router } from '../v1/kit.js';
import { createHistoryService, type HistoryService } from './index.js';

const DEV_EPHEMERAL_SECRETS_KEY = createHash('sha256')
  .update('arbio-dev-local-access-secrets')
  .digest();

const resolveHistoryCipher = (deps: AppDeps): AccessSecretCipher => {
  if (deps.operations?.cipher) return deps.operations.cipher;
  const fallback = () => {
    try {
      return accessSecretCipherFromEnv();
    } catch (error) {
      if (!deps.env.isProduction) return createAccessSecretCipher(DEV_EPHEMERAL_SECRETS_KEY);
      throw error;
    }
  };
  return {
    get keyVersion() {
      return fallback().keyVersion;
    },
    seal: (id, value) => fallback().seal(id, value),
    open: (id, value) => fallback().open(id, value),
    fingerprint: (tenantId, value) => fallback().fingerprint(tenantId, value),
  };
};

/**
 * v1 routes of the `history` module (x-module: history in docs/api/openapi.yaml).
 * Owner: W1 evidence (history/memory search, feedback storage). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const historyRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const historyService: HistoryService =
    (ops as { readonly historyService?: HistoryService }).historyService ??
    createHistoryService({
      db: deps.db,
      cipher: resolveHistoryCipher(deps),
      now: () => deps.clock.now(),
      caseAnchors: caseAnchorsFrom(ops.cases),
    });

  r.get(
    '/history/resolutions',
    op('searchHistoricalResolutions'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        q?: string;
        similarToCaseId?: string;
        category?: ProblemCategory;
        propertyId?: string;
        unitId?: string;
      }>(req, 'searchHistoricalResolutions');
      const page = await historyService.searchResolutions(ctx, {
        ...(q.q ? { q: q.q } : {}),
        ...(q.similarToCaseId ? { similarToCaseId: q.similarToCaseId } : {}),
        ...(q.category ? { category: q.category } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.unitId ? { unitId: q.unitId } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      });
      sendPage(res, HistoricalResolutionHitPageSchema, { ...page, data: [...page.data] });
    }),
  );

  r.get(
    '/history/conversations',
    op('searchHistoricalConversations'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{
        q?: string;
        reservationId?: string;
        propertyId?: string;
        guestId?: string;
      }>(req, 'searchHistoricalConversations');
      const page = await historyService.searchConversations(ctx, {
        ...(q.q ? { q: q.q } : {}),
        ...(q.reservationId ? { reservationId: q.reservationId } : {}),
        ...(q.propertyId ? { propertyId: q.propertyId } : {}),
        ...(q.guestId ? { guestId: q.guestId } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      });
      sendPage(res, HistoricalConversationHitPageSchema, { ...page, data: [...page.data] });
    }),
  );

  r.post(
    '/feedback',
    op('createFeedback'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const input = parseBody(req, CreateFeedbackRequestSchema);
      return contractOf(FeedbackSchema, await historyService.recordFeedback(ctx, input));
    }, 201),
  );

  r.get(
    '/feedback',
    op('listFeedback'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const q = parseOperationQuery<{ caseId?: string; runId?: string }>(req, 'listFeedback');
      const page = await historyService.listFeedback(ctx, {
        ...(q.caseId ? { caseId: q.caseId } : {}),
        ...(q.runId ? { runId: q.runId } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
        ...(q.limit ? { limit: q.limit } : {}),
      });
      sendPage(res, FeedbackPageSchema, { ...page, data: [...page.data] });
    }),
  );

  return r;
};
