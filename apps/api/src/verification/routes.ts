import {
  ConfirmFixRequestSchema,
  ResolutionIdSchema,
  ResolutionPageSchema,
  ResolutionSchema,
  VerificationResultSchema,
} from '@arbio-station/contracts';
import type { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import {
  caseIdOf,
  contractOf,
  expectVersion,
  fullCase,
  ifMatchOf,
  pageOfArray,
  parseOperationQuery,
  route,
  setEtag,
} from '../composition/http.js';
import { operationsOf } from '../composition/operations.js';
import { ProblemError } from '../errors.js';
import { parseBody, parseParams, sendPage } from '../http/index.js';
import { op, v1Router } from '../v1/kit.js';
import { REPAIR_VERIFIERS, type VerificationClaim } from './service.js';

/**
 * v1 routes of the `verification` module (x-module: verification in docs/api/openapi.yaml).
 * Owner: W3 operations (resolution verifiers). See docs/architecture/ownership.md.
 * Paths are relative to /v1. Keep op('<operationId>') first; replace notImplemented with the
 * handler. Adding/removing a route = changing packages/contracts/src/api/operations.ts first.
 */
export const verificationRoutes = (deps: AppDeps): Router => {
  const r = v1Router();
  const ops = operationsOf(deps);
  const { cases } = ops;

  /**
   * The problem-type verifier decides (A-021): staff/provider confirmation needs a confirmed,
   * completed repair receipt of a tool that proves this problem type (picked from the case's
   * actions); human_override is an audited staff assertion; guest_confirmation is the guest's.
   */
  r.post(
    '/cases/:caseId/confirm-fix',
    op('confirmFix'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const body = parseBody(req, ConfirmFixRequestSchema);
      const ifMatch = ifMatchOf(req);
      const s = await cases.snapshot(ctx, caseId);
      const problemId = body.problemId ?? s.case.primaryProblemId;
      const problem = s.problems.find((p) => p.id === problemId);
      if (!problem) throw new ProblemError('not_found', 404, 'Problem not found');
      let claim: VerificationClaim;
      if (body.method === 'guest_confirmation') claim = { kind: 'guest_confirmation' };
      else if (body.method === 'human_override') {
        if (ctx.actor.kind !== 'staff') throw new ProblemError('forbidden', 403);
        claim = {
          kind: 'human_override',
          assertion: {
            assertedBy: ctx.actor.staffId,
            assertedAt: ops.now(),
            // The request has no assertion kind; never claim an on-site check nobody stated
            // (safety problems need one, so they cannot be overridden here).
            kind: 'confirmed_with_provider',
            statement: body.summary,
            providerRef: null,
            evidenceIds: body.evidenceIds ?? [],
            attachmentIds: body.attachmentIds ?? [],
          },
        };
      } else {
        const verifiers = REPAIR_VERIFIERS[problem.fingerprint.category] ?? [];
        const receipt = s.actions
          .filter(
            (a) =>
              a.problemId === problemId &&
              a.state === 'confirmed' &&
              a.proof?.kind === 'receipt' &&
              a.proof.receipt.status === 'completed' &&
              verifiers.includes(a.toolId),
          )
          .at(-1);
        if (!receipt) {
          throw new ProblemError(
            'unprocessable',
            422,
            'No confirmed, completed repair receipt proves this problem type',
          );
        }
        claim = { kind: 'repair_receipt', actionId: receipt.id };
      }
      const result = await cases.execute(
        ctx,
        caseId,
        { type: 'verify_problem', problemId, claim },
        { ifMatch: expectVersion(ifMatch, s.case.version) },
      );
      const verified = result.events.find((e) => e.type === 'verification.completed');
      if (verified?.type !== 'verification.completed') throw new Error('no verification event');
      const updated = fullCase(result.case);
      setEtag(res, updated.version);
      return contractOf(VerificationResultSchema, {
        case: updated,
        resolution: verified.data.resolution,
        eventIds: result.eventIds,
      });
    }),
  );

  r.get(
    '/cases/:caseId/resolutions',
    op('listCaseResolutions'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const caseId = caseIdOf(req);
      const q = parseOperationQuery(req, 'listCaseResolutions');
      const s = await cases.snapshot(ctx, caseId);
      sendPage(res, ResolutionPageSchema, pageOfArray(s.resolutions, q, ['resolutions', caseId]));
    }),
  );

  r.get(
    '/resolutions/:resolutionId',
    op('getResolution'),
    route(async (req, res) => {
      const ctx = await ops.context(res);
      const { resolutionId } = parseParams(req, z.object({ resolutionId: ResolutionIdSchema }));
      return contractOf(ResolutionSchema, await cases.resolution(ctx, resolutionId));
    }),
  );
  return r;
};
