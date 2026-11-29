import type { ArbioDataSource } from '../data/source.js';
import { backupKeyBoxCodes, findBackupCodeConflict } from '../detectors/lock-battery.js';
import type { Action, Case } from '../domain/case.js';
import type { CommandOf } from '../domain/commands.js';
import type { Actor } from '../domain/common.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { insideBookingWindow } from './booking-window.js';
import type { HandlerContext } from './context.js';
import { approvingHuman } from './decide-actions.js';
import { releaseBlocked } from './decide-tree.js';
import type { Draft } from './draft.js';
import { findAction } from './queries.js';

export { CODE_RELEASE_ACTIONS } from '../config/actions.js';

/** Access codes the pack marks as no longer usable. */
const UNUSABLE = new Set(['expired', 'revoked', 'cancelled', 'deleted']);

/** What a release would hand over: resource references only, never a code. */
export interface ReleaseRef {
  readonly kind: 'key_box' | 'smart_lock_code';
  /** key box: the source that states the code (unit notes / knowledge id); lock: the slc-… id. */
  readonly resourceRef: string;
}

export type BackupAccessGate =
  | { readonly ok: true; readonly refs: readonly ReleaseRef[] }
  | { readonly ok: false; readonly rule: string; readonly reason: string };

const no = (rule: string, reason: string): BackupAccessGate => ({ ok: false, rule, reason });

/**
 * Phase 4 / HOW_WE_WORK §6.1: may this actor receive the backup code of this approved action
 * now? Pure: the same check backs the core command and the guest's "backup code ready" view.
 * - a person approved the release_backup_code action;
 * - the actor is the verified guest of exactly that reservation, which is on the case;
 * - no release_backup_code action for that reservation was executed before (once only);
 * - now is inside the booking window (arrival day 00:00 until check-out);
 * - the sources agree: when unit notes and knowledge disagree on the key box code (Studio 11),
 *   nothing is released and a person checks on site;
 * - something can be handed over: the agreed key box code (the backup key, §6.2) and the
 *   reservation's own smart-lock codes that are valid now.
 */
export const backupAccessGate = (input: {
  readonly state: Case;
  readonly action: Action;
  readonly actor: Actor;
  readonly data: ArbioDataSource;
  readonly now: Date;
}): BackupAccessGate => {
  const { state, action, actor, data, now } = input;
  const reservationId = action.params.reservationId;
  if (
    actor.source !== 'guest' ||
    typeof reservationId !== 'string' ||
    actor.reservationId !== reservationId ||
    !state.refs.reservationIds.includes(reservationId)
  ) {
    return no(
      'not_the_verified_guest',
      'Only the verified guest of this reservation receives its backup code',
    );
  }
  if (action.state !== 'approved') {
    return no('needs_approval', 'A person must approve the release first');
  }
  if (
    state.actions.some(
      (a) =>
        a.type === 'release_backup_code' &&
        a.state === 'executed' &&
        a.params.reservationId === reservationId,
    )
  ) {
    return no('already_released', 'The backup code for this reservation was already released');
  }
  const reservation = data.reservation(reservationId);
  if (!reservation || !insideBookingWindow(reservation, data, now)) {
    return no(
      'outside_booking_window',
      'Codes are released only from the arrival day until check-out',
    );
  }
  const unitId = reservation.unitResourceId;
  if (findBackupCodeConflict(unitId, data)) {
    return no(
      'backup_code_sources_disagree',
      'Unit notes and knowledge disagree on the backup code: a person checks on site (RULES.md D1)',
    );
  }
  const keyBox = backupKeyBoxCodes(unitId, data)[0];
  const at = now.getTime();
  const lockCodes = data
    .accessCodesForReservation(reservationId)
    .filter(
      (c) =>
        !UNUSABLE.has(c.status) &&
        new Date(c.validFrom).getTime() <= at &&
        at < new Date(c.validUntil).getTime(),
    )
    .sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  const refs: ReleaseRef[] = [
    ...(keyBox ? [{ kind: 'key_box' as const, resourceRef: keyBox.source }] : []),
    ...lockCodes.map((c) => ({ kind: 'smart_lock_code' as const, resourceRef: c.resourceId })),
  ];
  if (refs.length === 0) {
    return no(
      'no_valid_code',
      'No backup key box and no access code valid now: open the door remotely or call Property Management',
    );
  }
  return { ok: true, refs };
};

/**
 * The ONLY way a code leaves the system. Events carry resource references only
 * (AccessCodeReleased.resourceRef), NEVER the code: the API reads the code from the data pack
 * at response time and returns it to the guest only.
 */
export const releaseBackupCode = (
  cmd: CommandOf<'ReleaseBackupCode'>,
  draft: Draft,
  ctx: HandlerContext,
): DomainError | null => {
  const action = findAction(draft.state, cmd.actionId);
  if (!action) return domainError('UNKNOWN_ACTION', `No action ${cmd.actionId}`);
  if (action.type !== 'release_backup_code') {
    return domainError('VALIDATION_FAILED', `Action ${action.id} is not a backup code release`);
  }
  if (action.state === 'executed' || action.state === 'rejected') {
    return domainError('ACTION_NOT_PENDING', `Action ${action.id} is ${action.state}`);
  }
  const gate = backupAccessGate({
    state: draft.state,
    action,
    actor: cmd.actor,
    data: ctx.data,
    now: ctx.now,
  });
  if (!gate.ok) {
    draft.emit('PolicyEvaluated', {
      subject: 'release_backup_code',
      actionType: 'release_backup_code',
      actionId: action.id,
      allowed: false,
      rule: gate.rule,
      reason: gate.reason,
    });
    return null;
  }
  const reservationId = action.params.reservationId as string;
  return draft.approvedBy(approvingHuman(action, cmd.actor), () => {
    draft.emit('PolicyEvaluated', {
      subject: 'release_backup_code',
      actionType: 'release_backup_code',
      actionId: action.id,
      allowed: true,
      rule: 'verified_guest_in_booking_window',
      reason: 'Approved, verified guest, inside the booking window, sources agree',
    });
    // AccessCodeReleased below proves the server-side reveal. No delivery/execution claim.
    for (const ref of gate.refs) {
      draft.emit('AccessCodeReleased', {
        reservationId,
        actionId: action.id,
        resourceRef: ref.resourceRef,
        kind: ref.kind,
        channel: cmd.channel,
      });
    }
    releaseBlocked(draft, { kind: 'action', ref: action.id }, `Action ${action.id} was executed`);
    return null;
  });
};
