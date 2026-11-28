import { z } from 'zod';
import { ActorRefSchema } from '../actor.js';
import {
  EvidenceIdSchema,
  EvidenceLinkIdSchema,
  RunIdSchema,
  SourceIdSchema,
  TenantIdSchema,
} from '../ids.js';
import { UtcTimestampSchema } from '../primitives.js';
import { component } from '../registry.js';

/**
 * Visibility is evaluated BEFORE model-context assembly and before any response (D-011).
 * guest = may be shown to the guest of the linked reservation; staff = any staff with
 * evidence:read; restricted = needs evidence:read_restricted (owner finances, identity docs);
 * secret = never leaves the evidence store and never enters model context (access codes,
 * credentials: SEC-005).
 */
export const VisibilitySchema = component(
  'Visibility',
  z.enum(['guest', 'staff', 'restricted', 'secret']),
  'Who may see a source/evidence item (D-011, SEC-005).',
);
export type Visibility = z.infer<typeof VisibilitySchema>;

export const SourceTypeSchema = component(
  'SourceType',
  z.enum([
    'conversation',
    'message',
    'repair_job',
    'cleaning_job',
    'knowledge_article',
    'policy',
    'contact',
    'reservation',
    'property',
    'unit',
    'incident',
    'case',
    'resolution',
    'email',
    'device_event',
    'device',
    'tool_receipt',
    'attachment',
    'web_page',
    'feedback',
  ]),
  'Kind of original record.',
);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const SourceSchema = component(
  'Source',
  z.object({
    id: SourceIdSchema,
    tenantId: TenantIdSchema,
    sourceType: SourceTypeSchema,
    title: z.string().min(1).max(300),
    visibility: VisibilitySchema,
    system: z
      .enum(['arbio_pack', 'pms', 'station', 'comms', 'provider', 'web'])
      .describe('System of record the original came from.'),
    externalRef: z
      .string()
      .max(300)
      .nullable()
      .describe('Id in that system (e.g. pack resourceId).'),
    version: z.number().int().min(1),
    effectiveFrom: UtcTimestampSchema.nullable().describe('D-012 freshness window.'),
    effectiveUntil: UtcTimestampSchema.nullable(),
    supersededBy: SourceIdSchema.nullable(),
    sourceTimestamp: UtcTimestampSchema.nullable().describe(
      'When the original happened/was written.',
    ),
    capturedAt: UtcTimestampSchema.describe('When Station stored this version.'),
    contentHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
  'An immutable original record version with provenance (D-005, D-016).',
);
export type Source = z.infer<typeof SourceSchema>;

export const EvidenceSchema = component(
  'Evidence',
  z.object({
    id: EvidenceIdSchema,
    tenantId: TenantIdSchema,
    sourceId: SourceIdSchema,
    sourceType: SourceTypeSchema,
    visibility: VisibilitySchema,
    excerpt: z.object({
      text: z.string().max(4000),
      startOffset: z.number().int().min(0).nullable(),
      endOffset: z.number().int().min(0).nullable(),
      path: z.string().max(300).nullable().describe('JSON pointer inside a structured record.'),
    }),
    sourceTimestamp: UtcTimestampSchema.nullable(),
    capturedAt: UtcTimestampSchema,
    contentHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
  'An immutable excerpt of a source (span or field) that supports a claim.',
);
export type Evidence = z.infer<typeof EvidenceSchema>;

export const EvidenceTargetSchema = component(
  'EvidenceTarget',
  z.object({
    kind: z.enum(['case', 'problem', 'action', 'approval', 'run', 'resolution', 'claim']),
    id: z.string().min(1).max(100),
  }),
  'What an evidence link points at.',
);

export const EvidenceLinkSchema = component(
  'EvidenceLink',
  z.object({
    id: EvidenceLinkIdSchema,
    tenantId: TenantIdSchema,
    evidenceId: EvidenceIdSchema,
    target: EvidenceTargetSchema,
    relation: z.enum(['supports', 'contradicts', 'context', 'cited']),
    score: z.number().nullable().describe('Retrieval score (method-specific scale).'),
    rank: z.number().int().min(1).nullable(),
    relevanceReason: z.string().min(1).max(500).describe('Why this is relevant (S-005).'),
    retrieval: z.object({
      method: z.enum(['relational', 'full_text', 'vector', 'hybrid', 'manual', 'tool']),
      runId: RunIdSchema.nullable(),
      query: z.string().max(1000).nullable(),
    }),
    createdBy: ActorRefSchema,
    createdAt: UtcTimestampSchema,
  }),
  'Links evidence to a case/problem/action/claim with score and reason (D-005).',
);
export type EvidenceLink = z.infer<typeof EvidenceLinkSchema>;
