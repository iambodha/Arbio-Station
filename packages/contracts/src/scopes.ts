import { z } from 'zod';
import { component } from './registry.js';

/**
 * Scope catalogue (SEC-002). Every operation declares the scopes it requires
 * (`x-required-scopes`, all of them). Which principal holds which scope is decided by the
 * policy engine's role → scope matrix (owned by the policy workstream), never by clients.
 * `guest:*` scopes are only ever granted to a guest credential bound to one reservation.
 */
export const SCOPES = [
  'system:read',
  'me:read',
  'conversations:create',
  'conversations:read',
  'conversations:write',
  'conversations:identity',
  'conversations:handoff',
  'cases:read',
  'cases:write',
  'cases:resolve',
  'cases:escalate',
  'problems:read',
  'problems:write',
  'incidents:read',
  'incidents:write',
  'actions:read',
  'actions:propose',
  'actions:assert',
  'actions:operate',
  'approvals:read',
  'approvals:decide',
  'tools:read',
  'agent:run',
  'agent:read',
  'evidence:read',
  'evidence:read_restricted',
  'history:read',
  'feedback:write',
  'feedback:read',
  'followups:read',
  'followups:write',
  'properties:read',
  'reservations:read',
  'integrations:read',
  'audit:read',
  'learning:read',
  'learning:manage',
  'guest_links:issue',
  'guest:stay:read',
  'guest:cases:read',
  'guest:cases:write',
  'guest:requests:read',
  'guest:requests:write',
  'guest:notifications:read',
  'guest:notifications:write',
  'guest:access:reveal',
  'intake:events',
  'intake:messages',
  'intake:devices',
  'intake:pms',
  'intake:provider_callbacks',
  'demo:control',
] as const;

export const ScopeSchema = component('Scope', z.enum(SCOPES), 'Permission scope (SEC-002).');
export type Scope = z.infer<typeof ScopeSchema>;

/**
 * Who an operation is for. Drives the security scheme(s) and which projection is returned.
 * - public: no credential (health, readiness)
 * - staff: Better Auth session with TOTP (staffSession)
 * - guest: guest bearer token bound to one reservation (guestBearer)
 * - service: Station's own servers (voice, web BFF) via intakeHmac, optionally acting for a
 *   guest by also presenting guestBearer
 * - intake: external systems via intakeHmac (PMS, IoT, comms providers, vendors)
 * - participant: any party of a conversation (guest, service on behalf of a guest, staff)
 */
export const AudienceSchema = component(
  'Audience',
  z.enum(['public', 'staff', 'guest', 'service', 'intake', 'participant']),
  'Intended caller of an operation.',
);
export type Audience = z.infer<typeof AudienceSchema>;
