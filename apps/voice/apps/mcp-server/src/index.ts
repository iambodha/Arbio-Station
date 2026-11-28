import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  DEFAULT_MCP_SERVER_NAME,
  DEFAULT_MCP_SERVER_VERSION,
  UNIT_CONTEXT_RESOURCE_TEMPLATE,
  createArbioMcpServer
} from './server.js';
import {
  ARBIO_MCP_TOOL_NAMES,
  ArbioMcpError,
  TOOL_ALLOWED_ROLES,
  contextAudienceSchema,
  formatForbiddenMessage,
  isRoleAllowedForTool,
  mcpRoleSchema,
  resolveEffectiveAudience,
  type ArbioMcpErrorContext,
  type ArbioMcpHandlers,
  type ArbioMcpServerOptions,
  type ArbioMcpToolName,
  type CheckBuildingOccupancyInput,
  type ContextAudience,
  type ConversationTurnInput,
  type GetOncallRosterInput,
  type ListGuestTicketsInput,
  type ListStaffTicketsInput,
  type McpCaseChannel,
  type McpReporter,
  type McpRole,
  type OncallMember,
  type OncallRosterResult,
  type ProposeKbUpdateInput,
  type ResolveContextInput,
  type ResolvedUnitContext,
  type ScanProactiveSignalsInput,
  type SubmitCaseResult,
  type TriageAndBuildCaseInput,
  type UnitResourceEntry
} from './types.js';
import {
  boundedQuerySchema,
  checkBuildingOccupancyInputSchema,
  citySchema,
  conversationTurnInputSchema,
  dateOrIsoSchema,
  errorToolResult,
  forbiddenToolResult,
  getOncallRosterInputSchema,
  handleToolExecutionError,
  isoDatetimeSchema,
  listTicketsInputSchema,
  okJsonToolResult,
  proposeKbUpdateInputSchema,
  registerArbioTools,
  resolveContextInputSchema,
  safeIdSchema,
  safeUnitIdSchema,
  sanitizeGuestContext,
  sanitizeGuestTicketViews,
  scanProactiveSignalsInputSchema,
  submitCaseInputSchema,
  triageAndBuildCaseInputSchema
} from './tools.js';

export {
  ARBIO_MCP_TOOL_NAMES,
  ArbioMcpError,
  DEFAULT_MCP_SERVER_NAME,
  DEFAULT_MCP_SERVER_VERSION,
  TOOL_ALLOWED_ROLES,
  UNIT_CONTEXT_RESOURCE_TEMPLATE,
  boundedQuerySchema,
  checkBuildingOccupancyInputSchema,
  citySchema,
  contextAudienceSchema,
  conversationTurnInputSchema,
  createArbioMcpServer,
  dateOrIsoSchema,
  errorToolResult,
  forbiddenToolResult,
  formatForbiddenMessage,
  getOncallRosterInputSchema,
  handleToolExecutionError,
  isRoleAllowedForTool,
  isoDatetimeSchema,
  listTicketsInputSchema,
  mcpRoleSchema,
  okJsonToolResult,
  proposeKbUpdateInputSchema,
  registerArbioTools,
  resolveContextInputSchema,
  resolveEffectiveAudience,
  safeIdSchema,
  safeUnitIdSchema,
  sanitizeGuestContext,
  sanitizeGuestTicketViews,
  scanProactiveSignalsInputSchema,
  submitCaseInputSchema,
  triageAndBuildCaseInputSchema
};

export type {
  ArbioMcpErrorContext,
  ArbioMcpHandlers,
  ArbioMcpServerOptions,
  ArbioMcpToolName,
  CheckBuildingOccupancyInput,
  ContextAudience,
  ConversationTurnInput,
  GetOncallRosterInput,
  ListGuestTicketsInput,
  ListStaffTicketsInput,
  McpCaseChannel,
  McpReporter,
  McpRole,
  OncallMember,
  OncallRosterResult,
  ProposeKbUpdateInput,
  ResolveContextInput,
  ResolvedUnitContext,
  ScanProactiveSignalsInput,
  SubmitCaseResult,
  TriageAndBuildCaseInput,
  UnitResourceEntry
};

export interface StartStdioMcpServerOptions extends ArbioMcpServerOptions {
  stdin?: Readable;
  stdout?: Writable;
  maxBufferSize?: number;
}

export interface RunningStdioMcpServer {
  server: McpServer;
  transport: StdioServerTransport;
  close(): Promise<void>;
}

/**
 * Resolves the MCP role from environment variables, failing closed to `guest-readonly`
 * when `ARBIO_MCP_ROLE` is not set.
 */
export function parseMcpRoleFromEnv(env: NodeJS.ProcessEnv = process.env): McpRole {
  const raw = env['ARBIO_MCP_ROLE']?.trim();
  if (!raw) {
    return 'guest-readonly';
  }
  const parsed = mcpRoleSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid ARBIO_MCP_ROLE "${raw}". Expected one of: guest-readonly, staff-agent, operator-admin.`
    );
  }
  return parsed.data;
}

/**
 * Starts the Arbio MCP Server connected to a `StdioServerTransport`.
 * Never auto-invoked on module import so tests and programmatic callers never hang on stdin.
 */
export async function startStdioMcpServer(
  options: StartStdioMcpServerOptions
): Promise<RunningStdioMcpServer> {
  const server = createArbioMcpServer(options);
  const transport = new StdioServerTransport(
    options.stdin,
    options.stdout,
    options.maxBufferSize !== undefined ? { maxBufferSize: options.maxBufferSize } : undefined
  );

  await server.connect(transport);

  return {
    server,
    transport,
    close: async () => {
      await server.close();
    }
  };
}

/**
 * Returns true only when this module is executed directly as a CLI entrypoint
 * (cross-platform safe across POSIX and Windows path casing).
 */
export function isDirectCliInvocation(metaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) {
    return false;
  }
  try {
    const modulePath = resolve(fileURLToPath(metaUrl));
    const entryPath = resolve(argv1);
    if (process.platform === 'win32') {
      return modulePath.toLowerCase() === entryPath.toLowerCase();
    }
    return modulePath === entryPath;
  } catch {
    return false;
  }
}
