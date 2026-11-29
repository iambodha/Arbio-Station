import { createHash } from 'node:crypto';
import {
  defineTool,
  type Scope,
  TOOL_CATALOGUE,
  type ToolDef,
  type ToolDescriptor,
  ToolDescriptorSchema,
} from '@arbio-station/contracts';
import { z } from 'zod';

const ref = z.string().min(1).max(200);
const reservation = { reservationId: ref };
const dates = { from: z.iso.datetime(), to: z.iso.datetime() };
const schemas: Record<string, z.ZodType> = {
  comms: z.strictObject({
    ...reservation,
    channel: z.enum(['sms', 'whatsapp', 'email', 'ota_message']),
    text: z.string().min(1).max(4000),
    conversationId: ref.optional(),
  }),
  maintenance: z.strictObject({
    ...reservation,
    unitId: ref,
    description: z.string().min(1).max(2000),
    outcome: z.enum(['accept', 'decline']).optional(),
  }),
  cleaning: z.strictObject({
    ...reservation,
    unitId: ref,
    description: z.string().min(1).max(2000),
    outcome: z.enum(['accept', 'decline']).optional(),
  }),
  vendor: z.strictObject({
    ...reservation,
    unitId: ref,
    description: z.string().min(1).max(2000),
    amountEur: z.number().min(0).max(5000),
    outcome: z.enum(['accept', 'decline']).optional(),
  }),
  locks: z.strictObject({ ...reservation, lockId: ref }),
  pms: z.strictObject({ ...reservation }),
  payments: z.strictObject({
    ...reservation,
    amountEur: z.number().positive().max(500),
    reason: z.string().min(1).max(500),
  }),
  web_search: z.strictObject({ query: z.string().min(1).max(500) }),
};
const overrides: Record<string, z.ZodType> = {
  'maintenance.get_work_order': z.strictObject({ ...reservation, providerRef: ref }),
  'maintenance.cancel_work_order': z.strictObject({ ...reservation, providerRef: ref }),
  'cleaning.get_work_order': z.strictObject({ ...reservation, providerRef: ref }),
  'cleaning.cancel_work_order': z.strictObject({ ...reservation, providerRef: ref }),
  'locks.get_lock_status': z
    .strictObject({ lockId: ref.optional(), unitId: ref.optional() })
    .refine((v) => Boolean(v.lockId ?? v.unitId), 'lockId or unitId required'),
  'pms.extend_stay': z.strictObject({ ...reservation, ...dates, unitId: ref }),
  'pms.relocate_guest': z.strictObject({ ...reservation, ...dates, unitId: ref }),
  'pms.block_calendar': z.strictObject({ ...reservation, ...dates, unitId: ref }),
  'pms.approve_late_checkout': z.strictObject({ ...reservation, until: z.iso.datetime() }),
  'pms.approve_early_checkin': z.strictObject({ ...reservation, from: z.iso.datetime() }),
  'web_search.inspect_public_page': z.strictObject({
    url: z.url().refine((s) => {
      const u = new URL(s);
      return (
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !/^(localhost|.*\.localhost|.*\.local|\[.*\]|[\d.]+)$/.test(u.hostname)
      );
    }, 'Public HTTPS hostname required'),
  }),
};
export const resultSchema = z.strictObject({
  providerRef: ref,
  providerOutcome: z.string().max(100).optional(),
  etaAt: z.iso.datetime().nullable().optional(),
  deliveryStatus: z.string().max(100).optional(),
  status: z.string().min(1).max(100),
  reservationId: ref.optional(),
  unitId: ref.optional(),
  batteryLevel: z.number().min(0).max(100).optional(),
  amountEur: z.number().min(0).max(500).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  revision: z.number().int().positive().optional(),
});

/** All entries use defineTool. Credential writes require worker authority, distinct from reads. */
const catalogue = [
  ...TOOL_CATALOGUE,
  ...(
    [
      ['maintenance.cancel_work_order', 'maintenance', 'idempotent', 'approval'],
      ['cleaning.create_work_order', 'cleaning', 'idempotent', 'auto_notify'],
      ['cleaning.get_work_order', 'cleaning', 'none', 'safe_auto'],
      ['cleaning.cancel_work_order', 'cleaning', 'idempotent', 'approval'],
    ] as const
  ).map(([toolId, capability, sideEffect, defaultTier]) => ({
    toolId,
    capability,
    sideEffect,
    defaultTier,
    legacyActionType: null,
  })),
];
export const toolRegistry: ReadonlyMap<string, ToolDef> = new Map(
  catalogue.map((entry) => {
    const scopes: Scope[] =
      entry.sideEffect === 'none'
        ? ['reservations:read']
        : entry.capability === 'locks'
          ? ['actions:operate']
          : ['actions:propose'];
    const def = defineTool({
      id: entry.toolId,
      version: 1,
      title: entry.toolId,
      description: `Execute ${entry.toolId} through a labelled integration adapter.`,
      capability: entry.capability,
      requiredScopes: scopes,
      inputSchema: overrides[entry.toolId] ?? schemas[entry.capability] ?? z.never(),
      resultSchema,
      sideEffect: entry.sideEffect,
      timeoutMs: 15000,
      retryClass: entry.sideEffect === 'non_idempotent' ? 'reconcile_then_retry' : 'safe_retry',
      automationTier: entry.defaultTier,
      idempotencyKeyOf: (_input: unknown, actionId: string) =>
        `tool:${entry.toolId}:v1:${actionId}`,
    });
    return [entry.toolId, def];
  }),
);
export const toolOf = (id: string) => toolRegistry.get(id);
export const descriptorOf = (t: ToolDef): ToolDescriptor =>
  ToolDescriptorSchema.parse({
    ...t,
    inputSchema: z.toJSONSchema(t.inputSchema),
    resultSchema: z.toJSONSchema(t.resultSchema),
  });
export const stableId = (prefix: string, value: string) =>
  `${prefix}_${createHash('sha256').update(value).digest('hex').slice(0, 32)}`;
