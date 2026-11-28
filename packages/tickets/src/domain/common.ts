import { z } from 'zod';
import { ExternalPartyKindSchema, StaffRoleSchema, TeamIdSchema } from './enums.js';

/** ISO 8601 instant with offset or Z. All instants in events and cases use this. */
export const IsoSchema = z.iso.datetime({ offset: true });
export const LocalDateSchema = z.iso.date();
export const HourMinuteSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const CaseIdSchema = z.string().regex(/^cas-[0-9a-f]{12}$/);
export const ReservationIdSchema = z.string().regex(/^rsv-[0-9a-f]{12}$/);
export const UnitIdSchema = z.string().regex(/^unt-[0-9a-f]{12}$/);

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
  z.object({ source: z.literal('guest'), reservationId: ReservationIdSchema }),
  z.object({
    source: z.literal('staff'),
    staffId: z.string().min(1),
    team: TeamIdSchema,
    roles: z.array(StaffRoleSchema),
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
