import { z } from 'zod';
import {
  EventSourceSchema,
  ExternalPartyKindSchema,
  GuestRelationSchema,
  StaffRoleSchema,
  TeamIdSchema,
} from './enums.js';

/** ISO 8601 instant with offset or Z. All instants in events and cases use this. */
export const IsoSchema = z.iso.datetime({ offset: true });
export const LocalDateSchema = z.iso.date();
export const HourMinuteSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const CaseIdSchema = z.string().regex(/^cas-[0-9a-f]{12}$/);
export const ReservationIdSchema = z.string().regex(/^rsv-[0-9a-f]{12}$/);
export const UnitIdSchema = z.string().regex(/^unt-[0-9a-f]{12}$/);

/** A reservation touched by a ticket, and how (drives what that guest sees). */
export const AffectedReservationSchema = z.object({
  reservationId: ReservationIdSchema,
  unitId: UnitIdSchema,
  relation: GuestRelationSchema,
  language: z.string(),
});
export type AffectedReservation = z.infer<typeof AffectedReservationSchema>;

export const ExternalPartySchema = z.object({
  kind: ExternalPartyKindSchema,
  name: z.string().min(1).max(200),
});
export type ExternalParty = z.infer<typeof ExternalPartySchema>;

/**
 * Who is acting. The API layer authenticates and builds the Actor; the core trusts it
 * and enforces what each kind of actor may do.
 */
export const ActorSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('guest'),
    reservationId: ReservationIdSchema,
    /** Guest token id (jti), recorded in the audit envelope. */
    sessionId: z.string().optional(),
  }),
  z.object({
    source: z.literal('staff'),
    staffId: z.string().min(1),
    team: TeamIdSchema,
    roles: z.array(StaffRoleSchema),
    /** Auth session id, recorded in the audit envelope. */
    sessionId: z.string().optional(),
    /** True only when the session passed TOTP 2FA. Set by the API layer, never by clients. */
    mfaVerified: z.boolean().optional(),
  }),
  z.object({ source: z.literal('bot'), botId: z.string().min(1) }),
  z.object({ source: z.literal('system') }),
  z.object({ source: z.literal('arbio_data') }),
  z.object({ source: z.literal('external_party'), party: ExternalPartySchema }),
]);
export type Actor = z.infer<typeof ActorSchema>;
export type StaffActor = Extract<Actor, { source: 'staff' }>;

export const actorIdOf = (actor: Actor): string | null => {
  switch (actor.source) {
    case 'guest':
      return actor.reservationId;
    case 'staff':
      return actor.staffId;
    case 'bot':
      return actor.botId;
    case 'external_party':
      return actor.party.name;
    case 'system':
    case 'arbio_data':
      return null;
  }
};

export const SYSTEM_ACTOR: Actor = { source: 'system' };

/** Reference to who did something, as stored on entities (notes, actions, handovers). */
export const ActorRefSchema = z.object({
  source: EventSourceSchema,
  actorId: z.string().nullable(),
});
export type ActorRef = z.infer<typeof ActorRefSchema>;

export const actorRefOf = (actor: Actor): ActorRef => ({
  source: actor.source,
  actorId: actorIdOf(actor),
});

/** Session id and MFA flag of an actor, for the audit envelope. */
export const auditOf = (actor: Actor): { sessionId: string | null; mfaVerified: boolean } => {
  switch (actor.source) {
    case 'staff':
      return { sessionId: actor.sessionId ?? null, mfaVerified: actor.mfaVerified === true };
    case 'guest':
      return { sessionId: actor.sessionId ?? null, mfaVerified: false };
    default:
      return { sessionId: null, mfaVerified: false };
  }
};

/** Who must approve an action. Resolved against the case when the action is proposed. */
export const ApproverSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('team'), team: TeamIdSchema }),
  z.object({ kind: z.literal('team_lead'), team: TeamIdSchema }),
  /** Two distinct people: one from FinOps and one senior. */
  z.object({ kind: z.literal('finops_and_senior') }),
]);
export type Approver = z.infer<typeof ApproverSchema>;

export const approverLabel = (a: Approver): string => {
  switch (a.kind) {
    case 'none':
      return 'none';
    case 'team':
      return a.team;
    case 'team_lead':
      return `${a.team} lead`;
    case 'finops_and_senior':
      return 'finops + senior';
  }
};

/** Flat JSON parameters of an action. Scalars only, so they are safe to store and show. */
export const ActionParamsSchema = z.record(
  z.string(),
  z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
);
export type ActionParams = z.infer<typeof ActionParamsSchema>;
