import {
  type GuestBackupCodeRelease,
  GuestBackupCodeReleaseSchema,
  type RequestContext,
} from '@arbio-station/contracts';
import type { OperationsSnapshot } from '@arbio-station/tickets';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import {
  type AccessSecretCipher,
  type RevealedSecret,
  revealAccessSecrets,
} from '../db/access-secrets.js';
import type { Db } from '../db/client.js';
import { accessSecrets } from '../db/evidence-schema.js';
import { GuestError } from './errors.js';
import { requireGuestScope } from './session.js';
import { checkInStepsOf, insideBookingWindow, type StayFacts } from './stay.js';

/**
 * Backup access code release (HOW_WE_WORK §6.1, legacy core decide-access.ts, ported to the v1
 * case model). A code leaves the system only when ALL hold:
 * - a person approved a `locks.release_backup_code` action for exactly this reservation
 *   (policy tier `approval`: state authorized/executing/confirmed with an approval);
 * - now is inside the booking window (arrival day 00:00 local until check-out);
 * - every source naming a key box code for this stay agrees on one value (unit notes and
 *   knowledge disagree, e.g. Studio 11 → nothing is released, a person checks on site);
 * - something valid exists now: the unit's backup key box code and/or the reservation's own
 *   smart-lock codes valid now.
 * Every plaintext is read through the vault (`reveal_access_secret()`), which writes one
 * append-only `access_secret_reads` row per code (who, why, correlation id; never the value).
 * The codes exist only in the returned object: never logged, cached, evented or stored.
 */

export const RELEASE_TOOL_ID = 'locks.release_backup_code';
const RELEASED_STATES = new Set(['authorized', 'executing', 'confirmed']);
const TERMINAL_CASE_STATES: ReadonlySet<string> = new Set(['cancelled', 'resolved', 'failed']);
const UNUSABLE = new Set(['expired', 'revoked', 'cancelled', 'deleted']);

export interface ApprovedRelease {
  readonly caseId: string;
  readonly actionId: string;
}

/** The person-approved release action for the guest's reservation, if any. */
export const approvedReleaseIn = (
  reservationId: string,
  snapshots: readonly OperationsSnapshot[],
): ApprovedRelease | null => {
  for (const s of snapshots) {
    if (TERMINAL_CASE_STATES.has(s.case.state)) continue;
    if (!s.case.scope.reservationIds.includes(reservationId)) continue;
    for (const a of s.actions) {
      if (a.toolId !== RELEASE_TOOL_ID || !RELEASED_STATES.has(a.state) || !a.approvalId) continue;
      const input = (a.input ?? {}) as { reservationId?: unknown };
      const target =
        typeof input.reservationId === 'string'
          ? input.reservationId
          : s.case.scope.reservationIds.length === 1
            ? s.case.scope.reservationIds[0]
            : null;
      if (target === reservationId) return { caseId: s.case.id, actionId: a.id };
    }
  }
  return null;
};

const denied = (detail: string) => new GuestError('policy_denied', 403, detail);

/** The system principal that reads unit-level vault rows on behalf of an approved release. */
const releaseContext = (ctx: RequestContext): RequestContext => ({
  tenantId: ctx.tenantId,
  actor: { kind: 'system', component: 'job_runner' },
  scopes: [],
  correlationId: ctx.correlationId,
});

export const releaseBackupCode = async (
  deps: { readonly db: Db; readonly cipher: AccessSecretCipher | null; readonly now: Date },
  ctx: RequestContext,
  facts: StayFacts,
  snapshots: readonly OperationsSnapshot[],
): Promise<GuestBackupCodeRelease> => {
  const actor = requireGuestScope(ctx, 'guest:access:reveal');
  const { db, cipher, now } = deps;
  const r = facts.reservation;
  const release = approvedReleaseIn(actor.reservationId, snapshots);
  if (!release) throw denied('A person must approve the backup code release first');
  if (!insideBookingWindow(r, now)) {
    throw denied('Codes are released only from the arrival day until check-out');
  }
  if (!cipher) throw new GuestError('service_unavailable', 503, 'The code vault is not available');

  const chain = [facts.unit.id, facts.unit.buildingId, facts.unit.propertyId];
  const rows = await db
    .select({
      id: accessSecrets.id,
      kind: accessSecrets.kind,
      origin: accessSecrets.origin,
      reservationId: accessSecrets.reservationId,
      deviceId: accessSecrets.deviceId,
      validFrom: accessSecrets.validFrom,
      validUntil: accessSecrets.validUntil,
      status: accessSecrets.status,
      fingerprint: accessSecrets.valueFingerprint,
    })
    .from(accessSecrets)
    .where(
      and(
        eq(accessSecrets.tenantId, ctx.tenantId),
        or(
          and(
            eq(accessSecrets.reservationId, r.id),
            inArray(accessSecrets.kind, ['access_code', 'door_code', 'keybox_code']),
          ),
          and(
            isNull(accessSecrets.reservationId),
            eq(accessSecrets.kind, 'keybox_code'),
            or(inArray(accessSecrets.unitId, chain), inArray(accessSecrets.nodeId, chain)),
          ),
        ),
      ),
    );
  const at = now.getTime();
  const usable = rows.filter(
    (s) =>
      !UNUSABLE.has(s.status) &&
      (s.validFrom?.getTime() ?? Number.NEGATIVE_INFINITY) <= at &&
      at < (s.validUntil?.getTime() ?? Number.POSITIVE_INFINITY),
  );
  const lockCodes = usable
    .filter(
      (s) =>
        s.kind !== 'keybox_code' &&
        (s.validFrom?.getTime() ?? Number.NEGATIVE_INFINITY) <= at &&
        at < (s.validUntil?.getTime() ?? Number.POSITIVE_INFINITY),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  // Every source that names a key box code for this stay must agree on ONE value.
  const keyBoxes = usable.filter((s) => s.kind === 'keybox_code');
  if (new Set(keyBoxes.map((s) => s.fingerprint)).size > 1) {
    throw denied('Our records disagree on the backup code: a person checks on site and calls you');
  }
  const rank = (s: (typeof keyBoxes)[number]) =>
    (s.origin === 'structured' ? 0 : 2) + (s.reservationId ? 0 : 1);
  const keyBox = keyBoxes.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))[0];
  if (!keyBox && lockCodes.length === 0) {
    throw denied('No backup code is valid right now: please call us so we can open the door');
  }

  const purpose = `backup code release (case ${release.caseId}, action ${release.actionId}, guest session ${actor.sessionId})`;
  // Codes of the guest's own reservation are read as the guest; a unit-level key box code (no
  // reservation on the vault row) by the platform on the guest's approved behalf.
  const own = [...lockCodes, ...(keyBox?.reservationId ? [keyBox] : [])];
  const revealed: RevealedSecret[] = [
    ...(keyBox && !keyBox.reservationId
      ? await revealAccessSecrets(db, cipher, releaseContext(ctx), [keyBox.id], purpose)
      : []),
    ...(await revealAccessSecrets(
      db,
      cipher,
      ctx,
      own.map((c) => c.id),
      purpose,
    )),
  ];
  const meta = new Map(rows.map((s) => [s.id, s]));
  const lockName = new Map(
    checkInStepsOf(facts).flatMap((step) => (step.lockId ? [[step.lockId, step.title]] : [])),
  );
  revealed.sort((a, b) => (a.kind === 'keybox_code' ? -1 : b.kind === 'keybox_code' ? 1 : 0));
  return GuestBackupCodeReleaseSchema.parse({
    codes: revealed.map((s) => {
      const m = meta.get(s.id);
      const lock = m?.deviceId ? lockName.get(m.deviceId) : undefined;
      return {
        kind: s.kind === 'keybox_code' ? 'key_box_code' : 'door_code',
        label:
          s.kind === 'keybox_code' ? 'Backup key box' : (lock ?? 'Your door code').slice(0, 200),
        code: s.value,
        validFrom: m?.validFrom?.toISOString() ?? null,
        validUntil: m?.validUntil?.toISOString() ?? null,
      };
    }),
    releasedAt: now.toISOString(),
  });
};
