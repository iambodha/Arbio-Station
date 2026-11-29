import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { z } from 'zod';
import * as contracts from '../src/index.js';
import {
  API_TAGS,
  buildOpenApiDocument,
  componentRegistry,
  IDEMPOTENCY_EXEMPTIONS,
  idempotencyOf,
  OPERATIONS,
  type OperationDef,
  operationById,
  PATH_PARAMS,
  pathParamsOf,
  SCOPES,
  SignInEmailResponseSchema,
  STAFF_SESSION_COOKIE,
  TWO_FACTOR_CHALLENGE_COOKIE,
} from '../src/index.js';

const SPEC_PATH = fileURLToPath(new URL('../../../docs/api/openapi.yaml', import.meta.url));

type Json = Record<string, unknown>;
const spec = parse(readFileSync(SPEC_PATH, 'utf8')) as Json;
const components = (spec.components as Json).schemas as Record<string, Json>;
const paths = spec.paths as Record<string, Record<string, Json>>;
const exported = contracts as unknown as Record<string, unknown>;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const operations = Object.entries(paths).flatMap(([path, item]) =>
  METHODS.filter((m) => item[m]).map((method) => ({ path, method, op: item[method] as Json })),
);

const collectRefs = (node: unknown, out: Set<string>): Set<string> => {
  if (Array.isArray(node)) for (const v of node) collectRefs(v, out);
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.add(v);
      else collectRefs(v, out);
    }
  }
  return out;
};

describe('docs/api/openapi.yaml', () => {
  it('is exactly what the Zod contracts generate (run gen:openapi after changing contracts)', () => {
    expect(spec).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
  });

  it('is OpenAPI 3.1 with the conventions in info.description', () => {
    expect(spec.openapi).toBe('3.1.0');
    const info = spec.info as Json;
    expect(String(info.description)).toContain('## Conventions (ADR 0005)');
  });

  it('every components.schemas name N has the Zod export NSchema registered as N', () => {
    const missing: string[] = [];
    for (const name of Object.keys(components)) {
      const schema = exported[`${name}Schema`] as z.ZodType | undefined;
      if (!schema || componentRegistry.get(schema)?.id !== name) missing.push(name);
    }
    expect(missing).toEqual([]);
  });

  it('every registered Zod component is in components.schemas (vice versa)', () => {
    const notInSpec = [...contracts.registeredComponents().keys()].filter((n) => !components[n]);
    expect(notInSpec).toEqual([]);
  });

  it('contains every canonical entity (R-005) and projection (S3) by name', () => {
    const required = [
      'Tenant',
      'Guest',
      'Reservation',
      'Property',
      'Unit',
      'Conversation',
      'ConversationTurn',
      'Problem',
      'Case',
      'Incident',
      'Action',
      'ToolExecution',
      'Evidence',
      'EvidenceLink',
      'Approval',
      'Resolution',
      'AgentRun',
      'Feedback',
      'RequestContext',
      'GuestStay',
      'GuestCase',
      'OperationsRow',
      'CaseWorkspace',
      'EvidenceSource',
      'ApprovalCard',
      'AgentRunView',
      'ProblemDetails',
      'ToolReceipt',
      'AdapterStatus',
      'RuntimeMode',
      'EscalationReason',
      'CaseState',
      'DomainEvent',
      'ConversationStreamEvent',
    ];
    expect(required.filter((n) => !components[n])).toEqual([]);
    for (const n of required) expect(exported[`${n}Schema`]).toBeDefined();
  });

  it('has no dangling $ref', () => {
    const refs = collectRefs(spec, new Set());
    const dangling = [...refs].filter((r) => {
      const [, section, name] = /^#\/components\/([^/]+)\/(.+)$/.exec(r) ?? [];
      const bucket = section ? ((spec.components as Json)[section] as Json | undefined) : undefined;
      return !(name && bucket && name in bucket);
    });
    expect(dangling).toEqual([]);
  });
});

/** Every schema node of the spec that satisfies `match`. */
const schemaNodes = (node: unknown, match: (n: Json) => boolean, out: Json[] = []): Json[] => {
  if (Array.isArray(node)) for (const v of node) schemaNodes(v, match, out);
  else if (node && typeof node === 'object') {
    if (match(node as Json)) out.push(node as Json);
    for (const v of Object.values(node)) schemaNodes(v, match, out);
  }
  return out;
};

describe('value parity: Zod and the generated JSON Schema accept the same values', () => {
  // No JSON Schema validator is a dependency of this package, so the generated `pattern` is
  // evaluated as JSON Schema prescribes (ECMA-262, unicode) and compared with Zod value by value.
  const ACCEPTED = [
    '2026-11-28T09:00:00.000Z',
    '2026-11-28T09:00:00Z',
    '2026-11-28T23:59:59.123456789Z',
    '2024-02-29T00:00:00Z',
    '2000-02-29T12:00:00.5Z',
  ];
  const REJECTED = [
    '2026-11-28T10:15:00+01:00',
    '2026-11-28T09:00:00-00:00',
    '2026-11-28T09:00:00',
    '2026-11-28t09:00:00z',
    '2026-11-28 09:00:00Z',
    '2026-11-28T09:00Z',
    '2026-11-28T24:00:00Z',
    '2026-11-28T09:60:00Z',
    '2026-11-28T09:00:00.Z',
    '2026-02-30T09:00:00Z',
    '2025-02-29T00:00:00Z',
    '1900-02-29T00:00:00Z',
    '2026-11-28',
    '',
  ];

  it('UtcTimestamp keeps a UTC/Z-only pattern next to format: date-time', () => {
    const utc = components.UtcTimestamp as Json;
    expect(utc.format).toBe('date-time');
    expect(typeof utc.pattern).toBe('string');
    const re = new RegExp(String(utc.pattern), 'u');
    for (const v of ACCEPTED) {
      expect(contracts.UtcTimestampSchema.safeParse(v).success, `zod ${v}`).toBe(true);
      expect(re.test(v), `pattern ${v}`).toBe(true);
    }
    for (const v of REJECTED) {
      expect(contracts.UtcTimestampSchema.safeParse(v).success, `zod ${v}`).toBe(false);
      expect(re.test(v), `pattern ${v}`).toBe(false);
    }
  });

  it('no date-time in the spec goes without the UTC pattern (no offset-accepting timestamps)', () => {
    const dateTimes = schemaNodes(spec, (n) => n.format === 'date-time');
    expect(dateTimes.length).toBeGreaterThan(0);
    for (const n of dateTimes) expect(n.pattern).toBe((components.UtcTimestamp as Json).pattern);
  });

  it('LocalDate is format: date (RFC 3339 full-date) and Zod rejects every non-full-date', () => {
    expect(components.LocalDate).toMatchObject({ type: 'string', format: 'date' });
    for (const v of ['2026-11-28', '2024-02-29']) {
      expect(contracts.LocalDateSchema.safeParse(v).success, v).toBe(true);
    }
    for (const v of [
      '2026-02-30',
      '2025-02-29',
      '2026-11-28T00:00:00Z',
      '28.11.2026',
      '2026-1-1',
    ]) {
      expect(contracts.LocalDateSchema.safeParse(v).success, v).toBe(false);
    }
  });
});

describe('operations', () => {
  it('has the same operations as the operation table', () => {
    expect(operations.map((o) => o.op.operationId).sort()).toEqual(
      OPERATIONS.map((o) => o.operationId).sort(),
    );
  });

  it('every operation has a unique operationId, a declared tag, audience, scopes and module', () => {
    const tags = new Set<string>(API_TAGS.map((t) => t.name));
    const ids = new Set<string>();
    for (const { op } of operations) {
      const id = String(op.operationId);
      expect(ids.has(id), id).toBe(false);
      ids.add(id);
      expect(tags.has((op.tags as string[])[0] ?? ''), id).toBe(true);
      expect(op['x-audience'], id).toBeTypeOf('string');
      expect(Array.isArray(op['x-required-scopes']), id).toBe(true);
      expect(op['x-module'], id).toBeTypeOf('string');
      expect(Array.isArray(op.security), id).toBe(true);
      for (const s of op['x-required-scopes'] as string[]) {
        expect((SCOPES as readonly string[]).includes(s), `${id} ${s}`).toBe(true);
      }
    }
  });

  it('only public or 2FA-bootstrap operations go without scopes', () => {
    const scopeless = OPERATIONS.filter((o) => o.scopes.length === 0);
    for (const o of scopeless) {
      expect(o.audience === 'public' || o.path.startsWith('/v1/auth/'), o.operationId).toBe(true);
    }
  });

  it('every path is under /v1 and every path parameter has a schema', () => {
    for (const o of OPERATIONS) {
      expect(o.path.startsWith('/v1/'), o.operationId).toBe(true);
      for (const p of pathParamsOf(o.path))
        expect(PATH_PARAMS[p], `${o.operationId} {${p}}`).toBeDefined();
    }
  });

  it('requires Idempotency-Key on every non-GET call except the explicit, justified allow-list', () => {
    // Exactly these, each justified in ADR 0005 (W0-fix1 amendment). Adding one is a reviewed decision.
    expect([...IDEMPOTENCY_EXEMPTIONS.keys()].sort()).toEqual(
      [
        'enableTwoFactor',
        'getTotpUri',
        'sendVonageStepUp',
        'sendVonageTwoFactor',
        'signInEmail',
        'signOut',
        'verifyTotp',
        'verifyVonageStepUp',
        'verifyVonageTwoFactor',
      ].sort(),
    );
    for (const reason of IDEMPOTENCY_EXEMPTIONS.values()) expect(reason.length).toBeGreaterThan(20);
    const exemptInSpec: string[] = [];
    for (const { path, method, op } of operations) {
      if (method === 'get') continue;
      const id = String(op.operationId);
      const params = (op.parameters as Json[] | undefined) ?? [];
      const hasKey = params.some((p) => p.$ref === '#/components/parameters/IdempotencyKey');
      if (op['x-idempotency'] === 'none') {
        exemptInSpec.push(id);
        expect(hasKey, id).toBe(false);
        expect(op['x-idempotency-exemption'], id).toBe(IDEMPOTENCY_EXEMPTIONS.get(id));
      } else {
        expect(hasKey, `${method} ${path}`).toBe(true);
        expect(op['x-idempotency-exemption'], id).toBeUndefined();
      }
    }
    expect(exemptInSpec.sort()).toEqual([...IDEMPOTENCY_EXEMPTIONS.keys()].sort());
    for (const o of OPERATIONS) {
      const expected = o.method === 'get' || IDEMPOTENCY_EXEMPTIONS.has(o.operationId);
      expect(idempotencyOf(o), o.operationId).toBe(expected ? 'none' : 'required');
    }
    // Being under /v1/auth/ is no longer an exemption by itself; prototype keys never match.
    const probe = (over: Partial<OperationDef>): OperationDef => ({
      ...operationById('signOut'),
      ...over,
    });
    expect(idempotencyOf(probe({ operationId: 'newAuthThing', path: '/v1/auth/new-thing' }))).toBe(
      'required',
    );
    expect(idempotencyOf(probe({ operationId: 'constructor' }))).toBe('required');
    expect(idempotencyOf(probe({ operationId: '__proto__' }))).toBe('required');
  });

  it('documents problem+json errors and a default response everywhere', () => {
    for (const { op } of operations) {
      const responses = op.responses as Json;
      expect(responses.default, String(op.operationId)).toEqual({
        $ref: '#/components/responses/Problem',
      });
    }
    const problem = (spec.components as Json).responses as Record<string, Json>;
    expect(JSON.stringify(problem.Problem)).toContain('application/problem+json');
  });

  it('streams are text/event-stream with a registered frame schema', () => {
    const streams = OPERATIONS.filter((o) => o.success.stream);
    expect(streams.map((s) => s.operationId).sort()).toEqual(
      [
        'streamAgentRunEvents',
        'streamCaseEvents',
        'streamConversationEvents',
        'streamCopilotEvents',
        'streamGuestEvents',
        'streamStaffEvents',
      ].sort(),
    );
    for (const s of streams) {
      const op = paths[s.path]?.get as Json;
      const content = ((op.responses as Json)['200'] as Json).content as Json;
      expect(Object.keys(content), s.operationId).toEqual(['text/event-stream']);
    }
  });

  it('covers the S2 voice contract and the case commands S1 found unreachable', () => {
    const ids = new Set(OPERATIONS.map((o) => o.operationId));
    for (const id of [
      'createConversation',
      'submitTurn',
      'streamConversationEvents',
      'getConversationStatus',
      'completeIdentityChallenge',
      'createAttachment',
      'recordDeliveryEvents',
      'requestHandoff',
      'endConversation',
      'claimCase',
      'releaseCase',
      'handoverCase',
      'acceptHandover',
      'declineHandover',
      'escalateCase',
      'confirmFix',
      'completeSubticket',
      'cancelCase',
      'reopenCase',
      'addCaseNote',
      'approveApproval',
      'modifyApproval',
      'rejectApproval',
      'takeOverApproval',
      'getSource',
      'listCaseEvidence',
      'startAgentRun',
      'postCopilotMessage',
      'getAgentRun',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('models the Better Auth password → TOTP bootstrap (challenge cookie, no session yet)', () => {
    const schemes = (spec.components as Json).securitySchemes as Record<string, Json>;
    expect(schemes.twoFactorChallenge).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
      name: TWO_FACTOR_CHALLENGE_COOKIE,
    });
    expect(schemes.staffSession).toMatchObject({ in: 'cookie', name: STAFF_SESSION_COOKIE });
    const opOf = (id: string) => {
      const found = operations.find((o) => o.op.operationId === id);
      if (!found) throw new Error(id);
      return found.op;
    };

    const signIn = opOf('signInEmail');
    expect(signIn.security).toEqual([]);
    // verifyTotp: EITHER the challenge cookie (sign-in) OR the pre-enrolment session (enrolment);
    // it must never demand an already MFA-verified staff session.
    const verify = opOf('verifyTotp');
    expect(verify.security).toEqual([{ twoFactorChallenge: [] }, { staffSession: [] }]);
    expect(verify['x-mfa-required']).toBe(false);
    for (const id of ['enableTwoFactor', 'getTotpUri', 'signOut']) {
      expect(opOf(id).security, id).toEqual([{ staffSession: [] }]);
      expect(opOf(id)['x-mfa-required'], id).toBe(false);
    }
    // The challenge cookie authorizes only the 2FA challenge bootstrap endpoints (TOTP + Vonage).
    const challengeUsers = operations
      .filter(({ op }) => JSON.stringify(op.security).includes('twoFactorChallenge'))
      .map(({ op }) => op.operationId)
      .sort();
    expect(challengeUsers).toEqual(
      ['sendVonageTwoFactor', 'verifyTotp', 'verifyVonageTwoFactor'].sort(),
    );
    expect(
      OPERATIONS.filter((o) => o.twoFactorChallenge)
        .map((o) => o.operationId)
        .sort(),
    ).toEqual(['sendVonageTwoFactor', 'verifyTotp', 'verifyVonageTwoFactor'].sort());
    for (const id of ['sendVonageStepUp', 'verifyVonageStepUp']) {
      expect(opOf(id).security, id).toEqual([{ staffSession: [] }]);
      expect(opOf(id)['x-mfa-required'], id).toBe(true);
    }

    // Both password-step outcomes parse; the enrolled one carries no session data.
    expect(
      SignInEmailResponseSchema.safeParse({ twoFactorRedirect: true, twoFactorMethods: ['totp'] })
        .success,
    ).toBe(true);
    expect(
      SignInEmailResponseSchema.safeParse({
        twoFactorRedirect: true,
        twoFactorMethods: ['vonage_email', 'totp'],
        preferredTwoFactorMethod: 'vonage_email',
      }).success,
    ).toBe(true);
    const user = { id: 'u1', email: 'a@arbio-demo.test', name: 'A', twoFactorEnabled: false };
    expect(SignInEmailResponseSchema.safeParse({ redirect: false, user }).success).toBe(true);
    expect(SignInEmailResponseSchema.safeParse({ twoFactorRedirect: false }).success).toBe(false);
  });

  it('guest operations only use guest scopes and the guest bearer', () => {
    for (const o of OPERATIONS.filter((x) => x.audience === 'guest')) {
      expect(o.path.startsWith('/v1/guest/'), o.operationId).toBe(true);
      for (const s of o.scopes) expect(s.startsWith('guest:'), o.operationId).toBe(true);
    }
    for (const o of OPERATIONS.filter((x) => x.audience !== 'guest')) {
      for (const s of o.scopes) expect(s.startsWith('guest:'), o.operationId).toBe(false);
    }
  });
});
