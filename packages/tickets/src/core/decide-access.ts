import { findBackupCodeConflict } from '../detectors/lock-battery.js';
import type { CommandOf } from '../domain/commands.js';
import { type DomainError, domainError } from '../domain/errors.js';
import { insideBookingWindow } from './booking-window.js';
import type { HandlerContext } from './context.js';
import { approvingHuman } from './decide-actions.js';
import { releaseBlocked } from './decide-tree.js';
import type { Draft } from './draft.js';
import { findAction } from './queries.js';

/** Access codes the pack marks as no longer usable. */
const UNUSABLE = new Set(['expired', 'revoked', 'cancelled', 'deleted']);

const deny = (draft: Draft, actionId: string | null, rule: string, reason: string): null => {
  draft.emit('PolicyEvaluated', {
    subject: 'release_backup_code',
    actionType: 'release_backup_code',
    actionId,
    allowed: false,
    rule,
    reason,
  });
  return null;
};

/**
 * Phase 4 / HOW_WE_WORK §6.1: show a backup access code to the guest who cannot get in.
 * The ONLY way a code leaves the system, and only when every gate passes:
 * - a person approved the release_backup_code action (one tap, Guest Communication);
 * - the actor is the verified guest of exactly that reservation (guest token);
 * - now is inside the booking window (arrival day 00:00 until check-out);
 * - the sources agree: when unit notes and knowledge disagree on the backup code (Studio 11),
 *   nothing is released and a person must check on site;
 * - the reservation has a code that is valid right now.
 * Events carry resource ids only (AccessCodeReleased: the slc-… id), NEVER the code: the API
 * reads the code from the data pack at response time and returns it to the guest only.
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
  const reservationId = action.params.reservationId;
  const actor = cmd.actor;
  if (
    actor.source !== 'guest' ||
    typeof reservationId !== 'string' ||
    actor.reservationId !== reservationId
  ) {
    return deny(
      draft,
      action.id,
      'not_the_verified_guest',
      'Only the verified guest of this reservation receives its backup code',
    );
  }
  if (action.state !== 'approved') {
    return deny(draft, action.id, 'needs_approval', 'A person must approve the release first');
  }
  const reservation = ctx.data.reservation(reservationId);
  if (!reservation) return domainError('UNKNOWN_RESERVATION', `No reservation ${reservationId}`);
  if (!insideBookingWindow(reservation, ctx.data, ctx.now)) {
    return deny(
      draft,
      action.id,
      'outside_booking_window',
      'Codes are released only from the arrival day until check-out',
    );
  }
  if (findBackupCodeConflict(reservation.unitResourceId, ctx.data)) {
    return deny(
      draft,
      action.id,
      'backup_code_sources_disagree',
      'Unit notes and knowledge disagree on the backup code: a person checks on site (RULES.md D1)',
    );
  }
  const now = ctx.now.getTime();
  const codes = ctx.data
    .accessCodesForReservation(reservationId)
    .filter(
      (c) =>
        !UNUSABLE.has(c.status) &&
        new Date(c.validFrom).getTime() <= now &&
        now < new Date(c.validUntil).getTime(),
    )
    .sort((a, b) => a.resourceId.localeCompare(b.resourceId));
  if (codes.length === 0) {
    return deny(
      draft,
      action.id,
      'no_valid_code',
      'The reservation has no access code that is valid now: open the door remotely or call Property Management',
    );
  }
  return draft.approvedBy(approvingHuman(action, actor), () => {
    draft.emit('PolicyEvaluated', {
      subject: 'release_backup_code',
      actionType: 'release_backup_code',
      actionId: action.id,
      allowed: true,
      rule: 'verified_guest_in_booking_window',
      reason: 'Approved, verified guest, inside the booking window, sources agree',
    });
    draft.emit('ActionExecuted', { actionId: action.id, result: 'Shown to the verified guest' });
    for (const code of codes) {
      draft.emit('AccessCodeReleased', {
        reservationId,
        actionId: action.id,
        resourceRef: code.resourceId,
        kind: 'smart_lock_code',
        channel: cmd.channel,
      });
    }
    releaseBlocked(draft, { kind: 'action', ref: action.id }, `Action ${action.id} was executed`);
    return null;
  });
};
