import { randomBytes } from 'node:crypto';
import {
  actorRefOf,
  type HumanAssertion,
  HumanAssertionSchema,
  hasScopes,
  type RequestContext,
  type Resolution,
  ResolutionSchema,
} from '@arbio-station/contracts';
import { OperationsError, type OperationsSnapshot } from '@arbio-station/tickets';

export type VerificationClaim =
  | { readonly kind: 'guest_confirmation' }
  | { readonly kind: 'repair_receipt'; readonly actionId: string }
  | { readonly kind: 'human_override'; readonly assertion: HumanAssertion };

/** A receipt must prove a repair, not creation of a work order or delivery of a message. */
export const REPAIR_VERIFIERS: Readonly<Record<string, readonly string[]>> = {
  heating_hot_water: ['maintenance.confirm_heating_repair', 'maintenance.complete_heating_repair'],
  equipment: ['maintenance.confirm_equipment_repair', 'maintenance.complete_equipment_repair'],
  internet: ['maintenance.confirm_internet_repair', 'maintenance.complete_internet_repair'],
  access: ['maintenance.confirm_access_repair', 'maintenance.complete_access_repair'],
  water: ['maintenance.confirm_water_repair', 'maintenance.complete_water_repair'],
  power: ['maintenance.confirm_power_repair', 'maintenance.complete_power_repair'],
};

/**
 * Verify a named problem against persisted action proof. The result must be recorded through
 * CaseService.execute(record_resolution, If-Match); this service cannot write case state.
 */
export class VerificationService {
  constructor(
    readonly now: () => string = () => new Date().toISOString(),
    readonly id: () => string = () => `res_${randomBytes(16).toString('hex')}`,
  ) {}
  verify(
    ctx: RequestContext,
    snapshot: OperationsSnapshot,
    problemId: string,
    claim: VerificationClaim,
  ): Resolution {
    const c = snapshot.case;
    if (c.tenantId !== ctx.tenantId) throw new OperationsError('not_found', 'Case not found');
    const p = snapshot.problems.find((p) => p.id === problemId);
    if (!p) throw new OperationsError('not_found', 'Problem not found');
    if (c.state !== 'verifying')
      throw new OperationsError('invalid_transition', 'Verification requires verifying state');
    const now = this.now();
    let method: Resolution['method'];
    let summary: string;
    let evidenceIds: string[] = [];
    let actionIds: string[] = [];
    switch (claim.kind) {
      case 'guest_confirmation':
        if (!snapshot.fixReportedAt?.[problemId])
          throw new OperationsError('validation_failed', 'This problem has no reported fix');
        if (
          ctx.actor.kind !== 'guest' ||
          !hasScopes(ctx, ['guest:cases:write']) ||
          ctx.actor.reservationId !== p.reservationId
        )
          throw new OperationsError(
            'forbidden',
            'Only the verified guest of this problem may confirm',
          );
        if (p.fingerprint.category === 'safety')
          throw new OperationsError(
            'validation_failed',
            'Safety problems require an on-site human override',
          );
        method = 'guest_confirmation';
        summary = 'The verified guest confirmed this named problem is fixed.';
        break;
      case 'human_override': {
        const assertion = HumanAssertionSchema.parse(claim.assertion);
        if (
          ctx.actor.kind !== 'staff' ||
          !hasScopes(ctx, ['cases:resolve', 'actions:assert']) ||
          assertion.assertedBy !== ctx.actor.staffId ||
          assertion.assertedAt > now
        )
          throw new OperationsError(
            'forbidden',
            'Human override requires an authenticated staff assertion',
          );
        if (p.fingerprint.category === 'safety' && assertion.kind !== 'confirmed_on_site')
          throw new OperationsError(
            'validation_failed',
            'Safety override requires on-site confirmation',
          );
        method = 'human_override';
        summary = assertion.statement;
        evidenceIds = assertion.evidenceIds;
        break;
      }
      case 'repair_receipt': {
        if (
          !hasScopes(ctx, ['cases:resolve']) ||
          !['system', 'staff', 'service'].includes(ctx.actor.kind)
        )
          throw new OperationsError('forbidden', 'Verifier authority required');
        const a = snapshot.actions.find(
          (a) => a.id === claim.actionId && a.problemId === problemId,
        );
        if (
          !a ||
          a.state !== 'confirmed' ||
          a.proof?.kind !== 'receipt' ||
          a.proof.receipt.status !== 'completed'
        )
          throw new OperationsError(
            'validation_failed',
            'A confirmed completed repair receipt is required',
          );
        if (!REPAIR_VERIFIERS[p.fingerprint.category]?.includes(a.toolId))
          throw new OperationsError(
            'validation_failed',
            'This action does not prove repair of this problem type',
          );
        method = ctx.actor.kind === 'staff' ? 'staff_verification' : 'provider_confirmation';
        summary = 'A completed repair receipt confirms the problem-type repair.';
        actionIds = [a.id];
        evidenceIds = a.proof.receipt.evidenceId ? [a.proof.receipt.evidenceId] : [];
        break;
      }
    }
    return ResolutionSchema.parse({
      id: this.id(),
      tenantId: ctx.tenantId,
      caseId: c.id,
      problemId,
      verdict: 'resolved',
      method,
      verifierId: p.verifierId,
      summary,
      evidenceIds,
      actionIds,
      verifiedBy: actorRefOf(ctx.actor),
      verifiedAt: now,
      cost: null,
      timeToResolveMinutes: Math.max(
        0,
        Math.floor((Date.parse(now) - Date.parse(p.firstReportedAt)) / 60000),
      ),
    });
  }
}
