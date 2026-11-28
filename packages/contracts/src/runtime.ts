import { z } from 'zod';
import { AdapterIdSchema } from './ids.js';
import { UtcTimestampSchema } from './primitives.js';
import { component } from './registry.js';

/**
 * Runtime mode of the whole deployment (R-006, ADR 0006).
 * - simulation: every adapter is a simulator; outcomes are labelled simulated everywhere.
 * - sandbox: adapters talk to provider sandboxes (or simulators, labelled per adapter).
 * - live: adapters talk to real providers; a simulator may never be used.
 * There is no automatic fallback between modes: a failing live adapter is `degraded` or
 * `unavailable`, and its actions end `execution_failed` / `execution_unknown`.
 */
export const RuntimeModeSchema = component(
  'RuntimeMode',
  z.enum(['simulation', 'sandbox', 'live']),
  'Deployment runtime mode.',
);
export type RuntimeMode = z.infer<typeof RuntimeModeSchema>;

/** Mode of one adapter, recorded on every ToolReceipt. */
export const AdapterModeSchema = component(
  'AdapterMode',
  z.enum(['simulated', 'sandbox', 'live']),
  'Which kind of backend an adapter talks to.',
);
export type AdapterMode = z.infer<typeof AdapterModeSchema>;

/** Modes an adapter may run in under each runtime mode. */
export const ALLOWED_ADAPTER_MODES: Readonly<Record<RuntimeMode, readonly AdapterMode[]>> = {
  simulation: ['simulated'],
  sandbox: ['sandbox', 'simulated'],
  live: ['live'],
};

export const AdapterCapabilitySchema = component(
  'AdapterCapability',
  z.enum([
    'pms',
    'comms',
    'maintenance',
    'cleaning',
    'vendor',
    'locks',
    'iot',
    'payments',
    'web_search',
    'llm',
    'speech',
    'storage',
  ]),
  'What an adapter integrates (I-001..I-009).',
);
export type AdapterCapability = z.infer<typeof AdapterCapabilitySchema>;

export const AdapterHealthSchema = component(
  'AdapterHealth',
  z.enum(['operational', 'degraded', 'unavailable', 'unconfigured']),
  'Health of an adapter. Anything but operational is shown as "degraded" in UIs (I-011).',
);
export type AdapterHealth = z.infer<typeof AdapterHealthSchema>;

export const AdapterStatusSchema = component(
  'AdapterStatus',
  z.object({
    adapterId: AdapterIdSchema,
    capability: AdapterCapabilitySchema,
    provider: z.string().min(1).describe('Provider name, e.g. arbio_pack, twilio, nuki.'),
    mode: AdapterModeSchema,
    health: AdapterHealthSchema,
    label: z
      .enum(['simulated', 'sandbox', 'live', 'degraded'])
      .describe('The single badge a UI must show for this adapter (I-011).'),
    checkedAt: UtcTimestampSchema,
    lastError: z
      .object({ code: z.string(), at: UtcTimestampSchema })
      .nullable()
      .describe('Last failure (code only, never provider payloads or secrets).'),
    tools: z.array(z.string()).describe('Tool ids served by this adapter.'),
  }),
  'Status of one integration adapter (R-006 / I-011).',
);
export type AdapterStatus = z.infer<typeof AdapterStatusSchema>;

/** The badge for an adapter: degraded wins over the mode. */
export const adapterLabel = (mode: AdapterMode, health: AdapterHealth): AdapterStatus['label'] =>
  health === 'operational' ? mode : 'degraded';

export const SystemRuntimeSchema = component(
  'SystemRuntime',
  z.object({
    mode: RuntimeModeSchema,
    demo: z
      .boolean()
      .describe('Demo mode: simulated clock and scripted situations (implies simulation).'),
    clock: z.object({
      kind: z.enum(['system', 'simulated']),
      now: UtcTimestampSchema,
    }),
    version: z.object({
      commit: z.string().nullable(),
      builtAt: UtcTimestampSchema.nullable(),
      contractsVersion: z.string(),
    }),
  }),
  'Runtime facts every UI shows (simulation must be visible, R-006).',
);
export type SystemRuntime = z.infer<typeof SystemRuntimeSchema>;
