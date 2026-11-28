import { join, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import type { SystemOneBackendMode } from '@arbio-station/triage';
import {
  isDirectCliInvocation,
  parseMcpRoleFromEnv,
  startStdioMcpServer,
  type McpRole,
  type RunningStdioMcpServer
} from './index.js';
import {
  createLiveArbioMcpHandlers,
  type CreateLiveArbioMcpHandlersOptions,
  type LiveArbioMcpContext,
  type TriagePipelineConfig
} from './live-handlers.js';

const VALID_SYSTEM_ONE_BACKENDS = new Set<SystemOneBackendMode>([
  'auto',
  'systemone-http',
  'gemini-fast',
  'deterministic'
]);

function readNonEmptyEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value && value.length > 0 ? value : undefined;
}

/**
 * Resolves the MCP role from `ARBIO_MCP_ROLE` or `MCP_ROLE` using `parseMcpRoleFromEnv`,
 * failing closed to `guest-readonly` when neither is set.
 */
export function resolveCliRoleFromEnv(env: NodeJS.ProcessEnv = process.env): McpRole {
  const arbioRole = readNonEmptyEnv(env, 'ARBIO_MCP_ROLE');
  const mcpRole = readNonEmptyEnv(env, 'MCP_ROLE');
  const normalizedEnv: NodeJS.ProcessEnv = {
    ...env,
    ...(arbioRole === undefined && mcpRole !== undefined ? { ARBIO_MCP_ROLE: mcpRole } : {})
  };
  return parseMcpRoleFromEnv(normalizedEnv);
}

function parseSystemOneBackend(raw: string | undefined): SystemOneBackendMode | undefined {
  if (!raw) return undefined;
  if (VALID_SYSTEM_ONE_BACKENDS.has(raw as SystemOneBackendMode)) {
    return raw as SystemOneBackendMode;
  }
  throw new Error(
    `Invalid SYSTEM_ONE_BACKEND "${raw}". Expected one of: auto, systemone-http, gemini-fast, deterministic.`
  );
}

export interface ResolvedCliMcpConfig {
  role: McpRole;
  handlerOptions: CreateLiveArbioMcpHandlersOptions;
}

/**
 * Builds live MCP server options from process environment variables.
 * Never logs, prints, or returns secrets in diagnostic messages.
 */
export function resolveCliConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env
): ResolvedCliMcpConfig {
  const role = resolveCliRoleFromEnv(env);
  const arbioDataDir = readNonEmptyEnv(env, 'ARBIO_DATA_DIR');
  const dataDir = readNonEmptyEnv(env, 'DATA_DIR');
  const ticketDataDir = dataDir
    ? join(resolve(dataDir), 'tickets')
    : join(resolve('.data'), 'tickets');

  const backend = parseSystemOneBackend(readNonEmptyEnv(env, 'SYSTEM_ONE_BACKEND'));
  const systemOneUrl = readNonEmptyEnv(env, 'SYSTEM_ONE_URL');
  const systemOneApiKey = readNonEmptyEnv(env, 'SYSTEM_ONE_API_KEY');
  const systemOneModel = readNonEmptyEnv(env, 'SYSTEM_ONE_MODEL');
  const decisionModel = readNonEmptyEnv(env, 'GEMINI_DECISION_MODEL');
  const googleApiKey = readNonEmptyEnv(env, 'GOOGLE_API_KEY');

  const triageConfig: TriagePipelineConfig = {
    ...(backend !== undefined ? { backend } : {}),
    ...(systemOneUrl !== undefined ? { systemOneUrl } : {}),
    ...(systemOneApiKey !== undefined ? { systemOneApiKey } : {}),
    ...(systemOneModel !== undefined ? { systemOneModel } : {}),
    ...(decisionModel !== undefined ? { decisionModel } : {}),
    ...(googleApiKey !== undefined ? { googleApiKey } : {})
  };

  return {
    role,
    handlerOptions: {
      ...(arbioDataDir !== undefined ? { arbioDataDir } : {}),
      ticketDataDir,
      triageConfig
    }
  };
}

export interface RunLiveStdioMcpCliOptions {
  env?: NodeJS.ProcessEnv;
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Writable;
  allowLiveTriage?: boolean;
}

export interface RunningLiveStdioMcpCli extends RunningStdioMcpServer {
  role: McpRole;
  live: LiveArbioMcpContext;
}

/**
 * Boots the live Arbio MCP Server over stdio using environment configuration.
 * All diagnostics go strictly to stderr (never stdout, never secrets).
 */
export async function runLiveStdioMcpCli(
  options: RunLiveStdioMcpCliOptions = {}
): Promise<RunningLiveStdioMcpCli> {
  const env = options.env ?? process.env;
  const stderr = options.stderr ?? process.stderr;
  const { role, handlerOptions } = resolveCliConfigFromEnv(env);

  const live = createLiveArbioMcpHandlers({
    ...handlerOptions,
    ...(options.allowLiveTriage !== undefined ? { allowLiveTriage: options.allowLiveTriage } : {})
  });

  const running = await startStdioMcpServer({
    role,
    handlers: live.handlers,
    ...(options.stdin ? { stdin: options.stdin } : {}),
    ...(options.stdout ? { stdout: options.stdout } : {}),
    onError: ({ toolName, resourceUri, error }) => {
      const target = toolName ? `tool=${toolName}` : `resource=${resourceUri ?? 'unknown'}`;
      const errorName = error instanceof Error ? error.name : 'Error';
      stderr.write(`[arbio-mcp] handler error (${target}): ${errorName}\n`);
    }
  });

  stderr.write(
    `[arbio-mcp] stdio server ready (role=${role}, triageBackend=${live.triage.systemOne.resolvedBackend})\n`
  );

  return {
    ...running,
    role,
    live
  };
}

if (isDirectCliInvocation(import.meta.url)) {
  runLiveStdioMcpCli()
    .then((running) => {
      let closing = false;
      const shutdown = (signal: string): void => {
        if (closing) return;
        closing = true;
        process.stderr.write(`[arbio-mcp] ${signal} received; shutting down\n`);
        const force = setTimeout(() => process.exit(1), 5_000);
        force.unref();
        running.close().then(
          () => process.exit(0),
          () => process.exit(1)
        );
      };
      process.once('SIGINT', () => shutdown('SIGINT'));
      process.once('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((error: unknown) => {
      const detail =
        error instanceof Error &&
        (error.message.startsWith('Invalid ARBIO_MCP_ROLE') ||
          error.message.startsWith('Invalid SYSTEM_ONE_BACKEND'))
          ? error.message
          : 'check MCP_ROLE / ARBIO_DATA_DIR / DATA_DIR configuration';
      process.stderr.write(`[arbio-mcp] failed to start: ${detail}\n`);
      process.exit(1);
    });
}
