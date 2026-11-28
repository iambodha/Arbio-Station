import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import {
  caseChannelSchema,
  caseIntakePayloadSchema,
  caseScopeSchema,
  guestTicketStatusViewSchema,
  reporterSchema,
  teamSchema,
  ticketStatusSchema,
  unitIdParamSchema,
  urgencyLevelSchema,
  type GuestTicketStatusView
} from '@arbio-station/voice-contracts';
import {
  ArbioMcpError,
  TOOL_ALLOWED_ROLES,
  contextAudienceSchema,
  formatForbiddenMessage,
  isRoleAllowedForTool,
  resolveEffectiveAudience,
  type ArbioMcpErrorContext,
  type ArbioMcpHandlers,
  type ArbioMcpToolName,
  type CheckBuildingOccupancyInput,
  type GetOncallRosterInput,
  type ListGuestTicketsInput,
  type ListStaffTicketsInput,
  type McpRole,
  type ProposeKbUpdateInput,
  type ResolveContextInput,
  type ResolvedUnitContext,
  type ScanProactiveSignalsInput,
  type TriageAndBuildCaseInput
} from './types.js';

export const safeUnitIdSchema = unitIdParamSchema.refine(
  (value) => !value.includes('..'),
  'unitId must not contain path traversal sequences'
);

export const safeIdSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9._:-]*$/i, 'Invalid identifier format')
  .refine((value) => !value.includes('..'), 'Identifier must not contain path traversal sequences');

export const dateOrIsoSchema = z
  .string()
  .min(10)
  .max(40)
  .regex(
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/,
    'Expected ISO-8601 date (YYYY-MM-DD) or datetime with timezone offset'
  );

export const isoDatetimeSchema = z.string().datetime({ offset: true });
export const citySchema = z.string().trim().min(1).max(80);
export const boundedQuerySchema = z.string().trim().min(1).max(500);

export const resolveContextInputSchema = z
  .object({
    unitId: safeUnitIdSchema.describe('Arbio unit identifier (e.g. unt-a80ad179fd0b)'),
    audience: contextAudienceSchema
      .optional()
      .describe('Requested audience ("guest" or "staff"). Always forced to "guest" for guest-readonly role.'),
    reservationId: safeIdSchema.optional().describe('Optional reservation identifier to scope stay context'),
    query: boundedQuerySchema.optional().describe('Optional search query to focus context retrieval'),
    asOf: dateOrIsoSchema.optional().describe('Optional ISO date or datetime reference for timeline evaluation')
  })
  .strict();

export const checkBuildingOccupancyInputSchema = z
  .object({
    unitId: safeUnitIdSchema.describe('Arbio unit identifier whose building occupancy should be checked'),
    windowFrom: dateOrIsoSchema.optional().describe('Optional start date/datetime of the stay or relocation window'),
    windowTo: dateOrIsoSchema.optional().describe('Optional end date/datetime of the stay or relocation window'),
    asOf: dateOrIsoSchema.optional().describe('Optional reference date/datetime')
  })
  .strict();

export const scanProactiveSignalsInputSchema = z
  .object({
    unitId: safeUnitIdSchema.optional().describe('Optional unit filter'),
    buildingId: safeIdSchema.optional().describe('Optional building filter'),
    city: citySchema.optional().describe('Optional city filter'),
    asOf: dateOrIsoSchema.optional().describe('Optional reference date/datetime'),
    limit: z.number().int().min(1).max(100).optional().describe('Maximum proactive signals to return (1-100)')
  })
  .strict();

export const getOncallRosterInputSchema = z
  .object({
    team: teamSchema.optional().describe('Optional Arbio operations team filter'),
    city: citySchema.optional().describe('Optional city filter'),
    at: dateOrIsoSchema.optional().describe('Optional ISO date/datetime for shift evaluation')
  })
  .strict();

export const conversationTurnInputSchema = z
  .object({
    speaker: z.enum(['guest', 'arbio-station', 'staff', 'neighbour']),
    text: z.string().trim().min(1).max(4_000),
    photoId: safeIdSchema.optional()
  })
  .strict();

export const triageAndBuildCaseInputSchema = z
  .object({
    unitId: safeUnitIdSchema.describe('Arbio unit identifier'),
    reservationId: safeIdSchema.optional().describe('Optional reservation identifier'),
    sessionId: safeIdSchema.optional().describe('Optional voice session identifier'),
    channel: caseChannelSchema.optional().describe('Case intake channel'),
    reporter: reporterSchema.optional().describe('Case reporter role'),
    language: z.enum(['en', 'de', 'fr', 'it']).optional().describe('Conversation language'),
    transcript: z.string().trim().min(1).max(16_000).optional().describe('Raw conversation transcript text'),
    summary: z.string().trim().min(1).max(4_000).optional().describe('Concise issue summary'),
    messages: z
      .array(conversationTurnInputSchema)
      .min(1)
      .max(60)
      .optional()
      .describe('Structured conversation turns'),
    attemptedSteps: z
      .array(z.string().trim().min(1).max(500))
      .max(20)
      .optional()
      .describe('Troubleshooting steps already attempted'),
    localTime: isoDatetimeSchema.optional().describe('Local ISO datetime with timezone offset'),
    situationId: safeIdSchema.optional().describe('Optional situation/scenario identifier')
  })
  .strict();

export const submitCaseInputSchema = caseIntakePayloadSchema;

export const listTicketsInputSchema = z
  .object({
    unitId: safeUnitIdSchema
      .optional()
      .describe('Filter by unitId (required for guest-readonly unless reservationId is provided)'),
    reservationId: safeIdSchema
      .optional()
      .describe('Filter by reservationId (required for guest-readonly unless unitId is provided)'),
    status: ticketStatusSchema.optional().describe('Staff-only filter: ticket lifecycle status'),
    team: teamSchema.optional().describe('Staff-only filter: responsible Arbio team'),
    urgency: urgencyLevelSchema.optional().describe('Staff-only filter: urgency level (P0-P3)'),
    limit: z.number().int().min(1).max(100).optional().describe('Maximum number of tickets to return (1-100)')
  })
  .strict();

export const proposeKbUpdateInputSchema = z
  .object({
    ticketId: safeIdSchema.describe('Resolved ticket identifier motivating this knowledge base update'),
    unitId: safeUnitIdSchema.describe('Target unit identifier'),
    scope: caseScopeSchema.optional().describe('Knowledge scope'),
    targetLayer: z
      .enum(['unit', 'building', 'property', 'city'])
      .optional()
      .describe('Target knowledge layer'),
    title: z.string().trim().min(1).max(500).describe('Short title for the proposed knowledge base update'),
    proposedContent: z
      .string()
      .trim()
      .min(1)
      .max(4_000)
      .describe('Proposed knowledge base entry content (must not include guest/owner PII)'),
    rationale: z.string().trim().min(1).max(500).describe('Operational rationale for adding this update'),
    requestedBy: z.string().trim().min(1).max(120).optional().describe('Operator identifier')
  })
  .strict();

/**
 * Staff-private keys stripped from guest-projected context as defense-in-depth
 * so owner contacts, quotes, battery internals, conflict warnings, and precedent notes
 * can never leak to guest-facing callers.
 */
const STAFF_PRIVATE_CONTEXT_KEYS = new Set<string>([
  'operationalnotes',
  'pointofcontacts',
  'ownerconstraints',
  'smartlocks',
  'smartlockdevices',
  'emails',
  'unreademails',
  'unreademailcount',
  'openjobs',
  'openjobcount',
  'recentjobs',
  'buildingoccupancy',
  'situations',
  'recentconversations',
  'activereservation',
  'nextreservation',
  'hierarchy',
  'conflictwarnings',
  'staffnotes',
  'internalnotes',
  'owner',
  'ownercontact',
  'owneremail',
  'ownerphone',
  'ownerthreshold',
  'ownerapprovalthreshold',
  'ownerapprovalthresholdeur',
  'repairapprovalthresholdeur',
  'requirespreworkconsent',
  'approvalthreshold',
  'costquotes',
  'quotes',
  'vendorquotes',
  'estimatedcost',
  'smartlockinternals',
  'smartlockbattery',
  'batteryinternals',
  'batterylevel',
  'lockbattery',
  'lockstate',
  'deviceinternals',
  'aiobservation',
  'precedent',
  'precedentnotes',
  'precedents',
  'internalprecedents',
  'privatefacts',
  'internalfacts'
]);

function stripStaffPrivateFieldsDeep(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripStaffPrivateFieldsDeep(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (STAFF_PRIVATE_CONTEXT_KEYS.has(key.toLowerCase())) {
      continue;
    }
    out[key] = stripStaffPrivateFieldsDeep(entry, depth + 1);
  }
  return out;
}

/** Defense-in-depth projection ensuring guest context responses never leak staff-private fields. */
export function sanitizeGuestContext(result: ResolvedUnitContext): ResolvedUnitContext {
  const sanitized = stripStaffPrivateFieldsDeep(result) as Record<string, unknown>;

  sanitized['unitId'] = result.unitId;
  sanitized['audience'] = 'guest';

  if (Array.isArray(result.sources)) {
    sanitized['sources'] = result.sources.filter((source) => source.mayDisplay === true);
  }

  return sanitized as ResolvedUnitContext;
}

/**
 * Defense-in-depth projection ensuring guest ticket status responses only expose
 * `GuestTicketStatusView` fields and `guestVisible === true` timeline events.
 */
export function sanitizeGuestTicketViews(
  views: readonly GuestTicketStatusView[]
): GuestTicketStatusView[] {
  return views.map((view) => {
    const projected: GuestTicketStatusView = {
      ticketId: view.ticketId,
      title: view.title,
      status: view.status,
      urgencyLevel: view.urgencyLevel,
      guestStatus: view.guestStatus,
      updatedAt: view.updatedAt,
      ...(view.dueBy !== undefined ? { dueBy: view.dueBy } : {}),
      visibleEvents: view.visibleEvents.filter((event) => event.guestVisible === true)
    };
    return guestTicketStatusViewSchema.parse(projected);
  });
}

/** Builds a successful MCP tool response with structured JSON text content. */
export function okJsonToolResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

/** Builds an error MCP tool response without leaking stack traces. */
export function errorToolResult(message: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: message
      }
    ]
  };
}

/** Builds a structured RBAC denial MCP tool response. */
export function forbiddenToolResult(toolName: ArbioMcpToolName, role: McpRole): CallToolResult {
  return errorToolResult(formatForbiddenMessage(toolName, role));
}

/** Converts handler failures into safe, stack-free MCP error responses. */
export function handleToolExecutionError(
  toolName: ArbioMcpToolName,
  error: unknown,
  onError?: (context: ArbioMcpErrorContext) => void
): CallToolResult {
  onError?.({ toolName, error });

  if (error instanceof ArbioMcpError) {
    return errorToolResult(`${error.code}: ${error.message}`);
  }

  return errorToolResult(`INTERNAL_ERROR: Tool "${toolName}" failed to execute`);
}

interface RegisterArbioToolsOptions {
  role: McpRole;
  handlers: ArbioMcpHandlers;
  onError?: (context: ArbioMcpErrorContext) => void;
}

function readOnlyAnnotations(): ToolAnnotations {
  return {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false
  };
}

function writeAnnotations(idempotent = false): ToolAnnotations {
  return {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: idempotent,
    openWorldHint: false
  };
}

/**
 * Registers all 8 role-scoped Arbio MCP tools on `server`.
 * Every tool enforces strict RBAC before invoking any injected domain handler.
 */
export function registerArbioTools(server: McpServer, options: RegisterArbioToolsOptions): void {
  const { role, handlers, onError } = options;

  // 1. arbio_resolve_context (guest-readonly, staff-agent, operator-admin)
  server.registerTool(
    'arbio_resolve_context',
    {
      title: 'Resolve Arbio Unit Context',
      description: `Resolve multi-layer context for an Arbio unit. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_resolve_context.join(', ')}. For guest-readonly, audience is always forced to "guest".`,
      inputSchema: resolveContextInputSchema,
      annotations: readOnlyAnnotations()
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_resolve_context';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      try {
        const effectiveAudience = resolveEffectiveAudience(role, args.audience);
        const input: ResolveContextInput = {
          unitId: args.unitId,
          audience: effectiveAudience,
          ...(args.reservationId !== undefined ? { reservationId: args.reservationId } : {}),
          ...(args.query !== undefined ? { query: args.query } : {}),
          ...(args.asOf !== undefined ? { asOf: args.asOf } : {})
        };
        const resolved = await handlers.resolveContext(input);
        const output = effectiveAudience === 'guest' ? sanitizeGuestContext(resolved) : resolved;
        return okJsonToolResult(output);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 2. arbio_check_building_occupancy (staff-agent, operator-admin)
  server.registerTool(
    'arbio_check_building_occupancy',
    {
      title: 'Check Building Occupancy',
      description: `Check same-building and same-city vacancy for relocation feasibility. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_check_building_occupancy.join(', ')}.`,
      inputSchema: checkBuildingOccupancyInputSchema,
      annotations: readOnlyAnnotations()
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_check_building_occupancy';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      try {
        const input: CheckBuildingOccupancyInput = {
          unitId: args.unitId,
          ...(args.windowFrom !== undefined ? { windowFrom: args.windowFrom } : {}),
          ...(args.windowTo !== undefined ? { windowTo: args.windowTo } : {}),
          ...(args.asOf !== undefined ? { asOf: args.asOf } : {})
        };
        const occupancy = await handlers.checkBuildingOccupancy(input);
        return okJsonToolResult(occupancy);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 3. arbio_scan_proactive_signals (staff-agent, operator-admin)
  server.registerTool(
    'arbio_scan_proactive_signals',
    {
      title: 'Scan Proactive Signals',
      description: `Scan operational signals (low battery, unread emails, double-bookings, turnover conflicts, appliances). Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_scan_proactive_signals.join(', ')}.`,
      inputSchema: scanProactiveSignalsInputSchema,
      annotations: readOnlyAnnotations()
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_scan_proactive_signals';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      try {
        const input: ScanProactiveSignalsInput = {
          ...(args.unitId !== undefined ? { unitId: args.unitId } : {}),
          ...(args.buildingId !== undefined ? { buildingId: args.buildingId } : {}),
          ...(args.city !== undefined ? { city: args.city } : {}),
          ...(args.asOf !== undefined ? { asOf: args.asOf } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {})
        };
        const signals = await handlers.scanProactiveSignals(input);
        return okJsonToolResult(signals);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 4. arbio_get_oncall_roster (staff-agent, operator-admin)
  server.registerTool(
    'arbio_get_oncall_roster',
    {
      title: 'Get On-Call Roster',
      description: `Query Arbio on-duty and on-call staff availability by team and city. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_get_oncall_roster.join(', ')}.`,
      inputSchema: getOncallRosterInputSchema,
      annotations: readOnlyAnnotations()
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_get_oncall_roster';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      try {
        const input: GetOncallRosterInput = {
          ...(args.team !== undefined ? { team: args.team } : {}),
          ...(args.city !== undefined ? { city: args.city } : {}),
          ...(args.at !== undefined ? { at: args.at } : {})
        };
        const roster = await handlers.getOncallRoster(input);
        return okJsonToolResult(roster);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 5. arbio_triage_and_build_case (staff-agent, operator-admin)
  server.registerTool(
    'arbio_triage_and_build_case',
    {
      title: 'Triage and Build Case',
      description: `Run triage on a guest conversation or issue summary to build a CaseIntakePayload with Parent and Baby Ticket drafts. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_triage_and_build_case.join(', ')}.`,
      inputSchema: triageAndBuildCaseInputSchema,
      annotations: readOnlyAnnotations()
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_triage_and_build_case';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      if (
        args.transcript === undefined &&
        args.summary === undefined &&
        (args.messages === undefined || args.messages.length === 0)
      ) {
        return errorToolResult(
          'BAD_REQUEST: arbio_triage_and_build_case requires at least one of transcript, summary, or messages'
        );
      }

      try {
        const input: TriageAndBuildCaseInput = {
          unitId: args.unitId,
          ...(args.reservationId !== undefined ? { reservationId: args.reservationId } : {}),
          ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
          ...(args.channel !== undefined ? { channel: args.channel } : {}),
          ...(args.reporter !== undefined ? { reporter: args.reporter } : {}),
          ...(args.language !== undefined ? { language: args.language } : {}),
          ...(args.transcript !== undefined ? { transcript: args.transcript } : {}),
          ...(args.summary !== undefined ? { summary: args.summary } : {}),
          ...(args.messages !== undefined ? { messages: args.messages } : {}),
          ...(args.attemptedSteps !== undefined ? { attemptedSteps: args.attemptedSteps } : {}),
          ...(args.localTime !== undefined ? { localTime: args.localTime } : {}),
          ...(args.situationId !== undefined ? { situationId: args.situationId } : {})
        };
        const intakePayload = await handlers.triageAndBuildCase(input);
        return okJsonToolResult(intakePayload);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 6. arbio_submit_case (staff-agent, operator-admin)
  server.registerTool(
    'arbio_submit_case',
    {
      title: 'Submit Case Intake',
      description: `Idempotently submit a validated CaseIntakePayload into Arbio Ticketing Core. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_submit_case.join(', ')}.`,
      inputSchema: submitCaseInputSchema,
      annotations: writeAnnotations(true)
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_submit_case';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      if (!safeUnitIdSchema.safeParse(args.case.unitId).success) {
        return errorToolResult('BAD_REQUEST: case.unitId failed safe identifier validation');
      }

      try {
        const result = await handlers.submitCase(args);
        return okJsonToolResult(result);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 7. arbio_list_tickets (role-projected: guest-readonly -> GuestTicketStatusView[], staff/admin -> ParentTicket[])
  server.registerTool(
    'arbio_list_tickets',
    {
      title: 'List Arbio Tickets',
      description: `List tickets scoped to caller role. guest-readonly receives ONLY guest-safe status views and must provide reservationId or unitId. staff-agent and operator-admin receive full Parent/Baby Tickets. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_list_tickets.join(', ')}.`,
      inputSchema: listTicketsInputSchema,
      annotations: readOnlyAnnotations()
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_list_tickets';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      try {
        if (role === 'guest-readonly') {
          if (args.reservationId === undefined && args.unitId === undefined) {
            return errorToolResult(
              'BAD_REQUEST: guest-readonly callers must provide reservationId or unitId to list tickets'
            );
          }

          const guestInput: ListGuestTicketsInput = {
            ...(args.unitId !== undefined ? { unitId: args.unitId } : {}),
            ...(args.reservationId !== undefined ? { reservationId: args.reservationId } : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {})
          };
          const guestViews = await handlers.listGuestTicketViews(guestInput);
          return okJsonToolResult(sanitizeGuestTicketViews(guestViews));
        }

        const staffInput: ListStaffTicketsInput = {
          ...(args.unitId !== undefined ? { unitId: args.unitId } : {}),
          ...(args.reservationId !== undefined ? { reservationId: args.reservationId } : {}),
          ...(args.status !== undefined ? { status: args.status } : {}),
          ...(args.team !== undefined ? { team: args.team } : {}),
          ...(args.urgency !== undefined ? { urgency: args.urgency } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {})
        };
        const staffTickets = await handlers.listStaffTickets(staffInput);
        return okJsonToolResult(staffTickets);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );

  // 8. arbio_propose_kb_update (operator-admin ONLY)
  server.registerTool(
    'arbio_propose_kb_update',
    {
      title: 'Propose Knowledge Base Update',
      description: `Create a human-gated Knowledge Base update draft from a resolved ticket. Allowed roles: ${TOOL_ALLOWED_ROLES.arbio_propose_kb_update.join(', ')}.`,
      inputSchema: proposeKbUpdateInputSchema,
      annotations: writeAnnotations(false)
    },
    async (args) => {
      const toolName: ArbioMcpToolName = 'arbio_propose_kb_update';
      if (!isRoleAllowedForTool(role, toolName)) {
        return forbiddenToolResult(toolName, role);
      }

      try {
        const input: ProposeKbUpdateInput = {
          ticketId: args.ticketId,
          unitId: args.unitId,
          ...(args.scope !== undefined ? { scope: args.scope } : {}),
          ...(args.targetLayer !== undefined ? { targetLayer: args.targetLayer } : {}),
          title: args.title,
          proposedContent: args.proposedContent,
          rationale: args.rationale,
          ...(args.requestedBy !== undefined ? { requestedBy: args.requestedBy } : {})
        };
        const draft = await handlers.proposeKbUpdate(input);
        return okJsonToolResult(draft);
      } catch (error) {
        return handleToolExecutionError(toolName, error, onError);
      }
    }
  );
}
