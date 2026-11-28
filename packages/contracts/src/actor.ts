import { z } from 'zod';
import {
  CorrelationIdSchema,
  GuestIdSchema,
  ReservationIdSchema,
  RunIdSchema,
  StaffIdSchema,
  TeamIdSchema,
  TenantIdSchema,
} from './ids.js';
import { component } from './registry.js';
import { ScopeSchema } from './scopes.js';

export const StaffRoleSchema = component(
  'StaffRole',
  z.enum(['member', 'lead', 'senior', 'manager', 'admin']),
  'Staff role. Roles map to scopes in the policy engine; clients never send roles.',
);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

/** How a guest credential was obtained (V-008: caller-id alone never verifies). */
export const GuestVerificationSchema = component(
  'GuestVerification',
  z.enum(['guest_link', 'booking_reference', 'arrival_and_surname', 'staff_vouched']),
  'How the guest proved they belong to the reservation.',
);
export type GuestVerification = z.infer<typeof GuestVerificationSchema>;

export const ServiceIdSchema = component(
  'ServiceId',
  z.enum(['voice', 'web', 'worker', 'mcp']),
  "Station's own server-side clients (authenticated with per-service intake keys).",
);

/**
 * Who is acting. Built by the API from credentials, never accepted from a request body.
 * `agent` is the ONE central planner acting autonomously (ADR 0001); `system` is the platform
 * (scheduler, jobs, detectors); `external` is a provider/vendor/device delivering a signal.
 */
export const ActorSchema = component(
  'Actor',
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('staff'),
      staffId: StaffIdSchema,
      team: TeamIdSchema,
      roles: z.array(StaffRoleSchema),
      sessionId: z.string().min(1),
      mfaVerified: z.literal(true),
    }),
    z.object({
      kind: z.literal('guest'),
      guestId: GuestIdSchema.nullable(),
      reservationId: ReservationIdSchema,
      sessionId: z.string().min(1),
      verification: GuestVerificationSchema,
    }),
    z.object({
      kind: z.literal('agent'),
      agentId: z.literal('station'),
      runId: RunIdSchema,
      plannerId: z.string().min(1).describe('e.g. "llm:gemini-2.5-pro@2026-11" or "rules@1".'),
    }),
    z.object({
      kind: z.literal('service'),
      serviceId: ServiceIdSchema,
      keyId: z.string().min(1).describe('Intake key id that signed the request.'),
    }),
    z.object({
      kind: z.literal('system'),
      component: z.enum(['scheduler', 'job_runner', 'detector', 'importer', 'migration', 'demo']),
    }),
    z.object({
      kind: z.literal('external'),
      partyKind: z.enum([
        'pms',
        'technician',
        'vendor',
        'building_management',
        'cleaning_partner',
        'owner',
        'platform',
        'device',
        'comms_provider',
        'other',
      ]),
      name: z.string().min(1).max(200),
      keyId: z.string().min(1).nullable(),
    }),
  ]),
  'Authenticated actor of a request or event.',
);
export type Actor = z.infer<typeof ActorSchema>;
export type ActorKind = Actor['kind'];

/** Compact actor reference stored on entities and events. */
export const ActorRefSchema = component(
  'ActorRef',
  z.object({
    kind: z.enum(['staff', 'guest', 'agent', 'service', 'system', 'external']),
    id: z
      .string()
      .nullable()
      .describe('staffId | reservationId | runId | serviceId | component | party name.'),
    displayName: z.string().nullable(),
  }),
  'Who did something (as recorded on entities and events).',
);
export type ActorRef = z.infer<typeof ActorRefSchema>;

export const actorRefOf = (actor: Actor, displayName: string | null = null): ActorRef => {
  switch (actor.kind) {
    case 'staff':
      return { kind: 'staff', id: actor.staffId, displayName };
    case 'guest':
      return { kind: 'guest', id: actor.reservationId, displayName };
    case 'agent':
      return { kind: 'agent', id: actor.runId, displayName: displayName ?? 'Station' };
    case 'service':
      return { kind: 'service', id: actor.serviceId, displayName };
    case 'system':
      return { kind: 'system', id: actor.component, displayName };
    case 'external':
      return { kind: 'external', id: actor.name, displayName: displayName ?? actor.name };
  }
};

/**
 * The context every layer receives (R-005, SEC-001). Built once per request/job by the API or
 * worker; services never construct it from request bodies.
 */
export const RequestContextSchema = component(
  'RequestContext',
  z.object({
    tenantId: TenantIdSchema,
    actor: ActorSchema,
    scopes: z.array(ScopeSchema),
    correlationId: CorrelationIdSchema,
  }),
  'Tenant, actor, granted scopes and correlation id of one request or job.',
);
export type RequestContext = z.infer<typeof RequestContextSchema>;

export const hasScopes = (ctx: RequestContext, required: readonly string[]): boolean =>
  required.every((s) => (ctx.scopes as readonly string[]).includes(s));
