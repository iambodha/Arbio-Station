import { z } from 'zod';
import {
  caseChannelSchema,
  reporterSchema,
  type BuildingOccupancy,
  type CaseIntakePayload,
  type CaseScope,
  type ConflictWarning,
  type GuestTicketStatusView,
  type KbUpdateDraft,
  type ParentTicket,
  type ProactiveSignal,
  type SourceReference,
  type Team,
  type TicketStatus,
  type UrgencyLevel
} from '@arbio-station/voice-contracts';

export type McpCaseChannel = z.infer<typeof caseChannelSchema>;
export type McpReporter = z.infer<typeof reporterSchema>;

/** Access-control role assigned to an MCP server instance. */
export const mcpRoleSchema = z.enum(['guest-readonly', 'staff-agent', 'operator-admin']);
export type McpRole = z.infer<typeof mcpRoleSchema>;

/** Context projection audience. Guest-readonly servers are always pinned to 'guest'. */
export const contextAudienceSchema = z.enum(['guest', 'staff']);
export type ContextAudience = z.infer<typeof contextAudienceSchema>;

export const ARBIO_MCP_TOOL_NAMES = [
  'arbio_resolve_context',
  'arbio_check_building_occupancy',
  'arbio_scan_proactive_signals',
  'arbio_get_oncall_roster',
  'arbio_triage_and_build_case',
  'arbio_submit_case',
  'arbio_list_tickets',
  'arbio_propose_kb_update'
] as const;

export type ArbioMcpToolName = (typeof ARBIO_MCP_TOOL_NAMES)[number];

/** Canonical RBAC allowlist per MCP tool. */
export const TOOL_ALLOWED_ROLES: Readonly<Record<ArbioMcpToolName, readonly McpRole[]>> = {
  arbio_resolve_context: ['guest-readonly', 'staff-agent', 'operator-admin'],
  arbio_check_building_occupancy: ['staff-agent', 'operator-admin'],
  arbio_scan_proactive_signals: ['staff-agent', 'operator-admin'],
  arbio_get_oncall_roster: ['staff-agent', 'operator-admin'],
  arbio_triage_and_build_case: ['staff-agent', 'operator-admin'],
  arbio_submit_case: ['staff-agent', 'operator-admin'],
  arbio_list_tickets: ['guest-readonly', 'staff-agent', 'operator-admin'],
  arbio_propose_kb_update: ['operator-admin']
};

/** Checks whether `role` is permitted to invoke `toolName`. */
export function isRoleAllowedForTool(role: McpRole, toolName: ArbioMcpToolName): boolean {
  return TOOL_ALLOWED_ROLES[toolName].includes(role);
}

/**
 * Computes the effective context audience for a role.
 * `guest-readonly` ALWAYS coerces to `'guest'` regardless of caller arguments.
 */
export function resolveEffectiveAudience(role: McpRole, requested?: ContextAudience): ContextAudience {
  if (role === 'guest-readonly') {
    return 'guest';
  }
  return requested ?? 'staff';
}

/** Formats a consistent structured authorization failure message. */
export function formatForbiddenMessage(toolName: ArbioMcpToolName, role: McpRole): string {
  const allowed = TOOL_ALLOWED_ROLES[toolName].join(' or ');
  return `FORBIDDEN: tool "${toolName}" requires role ${allowed} (current role: "${role}")`;
}

/**
 * Caller-safe error thrown by injected handlers when a sanitized domain message
 * should be surfaced to the MCP client without leaking stack traces or internals.
 */
export class ArbioMcpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ArbioMcpError';
    this.code = code;
  }
}

export interface ResolveContextInput {
  unitId: string;
  audience: ContextAudience;
  reservationId?: string;
  query?: string;
  asOf?: string;
}

export interface ResolvedUnitContext {
  unitId: string;
  audience: ContextAudience;
  city?: string;
  buildingId?: string;
  propertyId?: string;
  reservationId?: string;
  summary?: string;
  sources?: SourceReference[];
  facts?: Record<string, unknown>;
  /** Staff-only contradiction warnings; never disclosed to guest audience. */
  conflictWarnings?: ConflictWarning[];
  [key: string]: unknown;
}

export interface CheckBuildingOccupancyInput {
  unitId: string;
  windowFrom?: string;
  windowTo?: string;
  asOf?: string;
}

export interface ScanProactiveSignalsInput {
  unitId?: string;
  buildingId?: string;
  city?: string;
  asOf?: string;
  limit?: number;
}

export interface GetOncallRosterInput {
  team?: Team;
  city?: string;
  at?: string;
}

export interface OncallMember {
  id: string;
  name: string;
  team: Team;
  role?: string;
  city?: string;
  shiftStatus: 'on-duty' | 'on-call' | 'off-shift' | 'unknown';
  shiftWindow?: string;
  contactChannel?: string;
  notes?: string;
}

export interface OncallRosterResult {
  evaluatedAt: string;
  team?: Team;
  city?: string;
  members: OncallMember[];
}

export interface ConversationTurnInput {
  speaker: 'guest' | 'arbio-station' | 'staff' | 'neighbour';
  text: string;
  photoId?: string;
}

export interface TriageAndBuildCaseInput {
  unitId: string;
  reservationId?: string;
  sessionId?: string;
  channel?: McpCaseChannel;
  reporter?: McpReporter;
  language?: 'en' | 'de' | 'fr' | 'it';
  transcript?: string;
  summary?: string;
  messages?: ConversationTurnInput[];
  attemptedSteps?: string[];
  localTime?: string;
  situationId?: string;
}

export interface SubmitCaseResult {
  ticket: ParentTicket;
  created: boolean;
  deduplicated?: boolean;
}

export interface ListGuestTicketsInput {
  unitId?: string;
  reservationId?: string;
  limit?: number;
}

export interface ListStaffTicketsInput {
  unitId?: string;
  reservationId?: string;
  status?: TicketStatus;
  team?: Team;
  urgency?: UrgencyLevel;
  limit?: number;
}

export interface ProposeKbUpdateInput {
  ticketId: string;
  unitId: string;
  scope?: CaseScope;
  targetLayer?: 'unit' | 'building' | 'property' | 'city';
  title: string;
  proposedContent: string;
  rationale: string;
  requestedBy?: string;
}

export interface UnitResourceEntry {
  unitId: string;
  name?: string;
  description?: string;
}

/**
 * Dependency-injected domain handlers consumed by the Arbio MCP Server.
 * Decouples transport & RBAC enforcement from underlying ops/triage/ticket packages.
 */
export interface ArbioMcpHandlers {
  resolveContext(input: ResolveContextInput): Promise<ResolvedUnitContext>;
  checkBuildingOccupancy(input: CheckBuildingOccupancyInput): Promise<BuildingOccupancy>;
  scanProactiveSignals(input: ScanProactiveSignalsInput): Promise<ProactiveSignal[]>;
  getOncallRoster(input: GetOncallRosterInput): Promise<OncallRosterResult>;
  triageAndBuildCase(input: TriageAndBuildCaseInput): Promise<CaseIntakePayload>;
  submitCase(input: CaseIntakePayload): Promise<SubmitCaseResult>;
  /** Strictly guest-safe status views; invoked exclusively for guest-readonly role. */
  listGuestTicketViews(input: ListGuestTicketsInput): Promise<GuestTicketStatusView[]>;
  /** Internal Parent + Baby tickets; invoked exclusively for staff-agent and operator-admin roles. */
  listStaffTickets(input: ListStaffTicketsInput): Promise<ParentTicket[]>;
  proposeKbUpdate(input: ProposeKbUpdateInput): Promise<KbUpdateDraft>;
  /** Optional callback to enumerate unit URIs for MCP resource discovery. */
  listUnits?: () => Promise<UnitResourceEntry[]>;
}

export interface ArbioMcpErrorContext {
  toolName?: ArbioMcpToolName;
  resourceUri?: string;
  error: unknown;
}

export interface ArbioMcpServerOptions {
  role: McpRole;
  handlers: ArbioMcpHandlers;
  name?: string;
  version?: string;
  /** Optional server-side diagnostic hook; never exposed to MCP clients. */
  onError?: (context: ArbioMcpErrorContext) => void;
}
