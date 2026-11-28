import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import {
  registerArbioTools,
  safeUnitIdSchema,
  sanitizeGuestContext
} from './tools.js';
import {
  ArbioMcpError,
  mcpRoleSchema,
  resolveEffectiveAudience,
  type ArbioMcpServerOptions
} from './types.js';

export const DEFAULT_MCP_SERVER_NAME = 'arbio-station-mcp';
export const DEFAULT_MCP_SERVER_VERSION = '0.1.0';
export const UNIT_CONTEXT_RESOURCE_TEMPLATE = 'arbio://units/{unitId}/context';

/**
 * Builds a role-scoped Arbio Station MCP server with all 8 tools and the
 * `arbio://units/{unitId}/context` resource template registered.
 */
export function createArbioMcpServer(options: ArbioMcpServerOptions): McpServer {
  const role = mcpRoleSchema.parse(options.role);
  const { handlers, onError } = options;

  const server = new McpServer({
    name: options.name ?? DEFAULT_MCP_SERVER_NAME,
    version: options.version ?? DEFAULT_MCP_SERVER_VERSION
  });

  registerArbioTools(server, { role, handlers, onError });

  const listUnits = handlers.listUnits;
  const unitContextTemplate = new ResourceTemplate(UNIT_CONTEXT_RESOURCE_TEMPLATE, {
    list: listUnits
      ? async () => {
          const entries = await listUnits();
          return {
            resources: entries
              .filter((entry) => safeUnitIdSchema.safeParse(entry.unitId).success)
              .map((entry) => ({
                uri: `arbio://units/${encodeURIComponent(entry.unitId)}/context`,
                name: entry.name ?? `Unit ${entry.unitId} context`,
                ...(entry.description !== undefined ? { description: entry.description } : {}),
                mimeType: 'application/json'
              }))
          };
        }
      : undefined
  });

  server.registerResource(
    'arbio_unit_context',
    unitContextTemplate,
    {
      title: 'Arbio Unit Context',
      description: `Role-projected multi-layer context for an Arbio unit (audience: "${resolveEffectiveAudience(role)}").`,
      mimeType: 'application/json'
    },
    async (uri, variables) => {
      const rawUnitId = Array.isArray(variables['unitId'])
        ? variables['unitId'][0]
        : variables['unitId'];
      const parsedUnitId = safeUnitIdSchema.safeParse(rawUnitId);
      if (!parsedUnitId.success) {
        throw new McpError(ErrorCode.InvalidParams, 'Invalid unitId in resource URI');
      }

      const effectiveAudience = resolveEffectiveAudience(role);
      try {
        const resolved = await handlers.resolveContext({
          unitId: parsedUnitId.data,
          audience: effectiveAudience
        });
        const projected = effectiveAudience === 'guest' ? sanitizeGuestContext(resolved) : resolved;
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: 'application/json',
              text: JSON.stringify(projected, null, 2)
            }
          ]
        };
      } catch (error) {
        onError?.({ resourceUri: uri.toString(), error });
        if (error instanceof McpError) {
          throw error;
        }
        if (error instanceof ArbioMcpError) {
          throw new McpError(ErrorCode.InternalError, `${error.code}: ${error.message}`);
        }
        throw new McpError(ErrorCode.InternalError, 'Failed to resolve unit context resource');
      }
    }
  );

  return server;
}
