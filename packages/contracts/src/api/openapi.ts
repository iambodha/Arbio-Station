import { z } from 'zod';
import { ERROR_TYPES, type ErrorType } from '../problem-details.js';
import { componentRegistry, registeredComponents } from '../registry.js';
import type { Audience } from '../scopes.js';
import { CONVENTIONS_MARKDOWN } from './conventions.js';
import {
  API_TAGS,
  IDEMPOTENCY_EXEMPTIONS,
  idempotencyOf,
  OPERATIONS,
  type OperationDef,
  PATH_PARAMS,
  pathParamsOf,
} from './operations.js';

export const CONTRACTS_VERSION = '0.1.0';

type JsonSchema = Record<string, unknown>;
type JsonObject = Record<string, unknown>;

const SCHEMA_URI = (id: string) => `#/components/schemas/${id}`;
const ref = (name: string): JsonObject => ({ $ref: SCHEMA_URI(name) });

const componentNameOf = (schema: z.ZodType): string | undefined =>
  componentRegistry.get(schema)?.id;

const requireComponent = (schema: z.ZodType, where: string): string => {
  const name = componentNameOf(schema);
  if (!name) throw new Error(`${where}: schema must be a registered component`);
  return name;
};

/**
 * Keeps the YAML readable: no ±2^53 integer bounds; `format: date` replaces its regex (RFC 3339
 * full-date is exactly Zod's date). date-time KEEPS Zod's pattern: `format: date-time` alone
 * allows offsets, while UtcTimestamp accepts only UTC with a `Z` suffix.
 */
const tidy = (ctx: { jsonSchema: JsonSchema }): void => {
  const s = ctx.jsonSchema;
  if (s.format === 'date') delete s.pattern;
  if (s.type === 'integer') {
    if (s.minimum === Number.MIN_SAFE_INTEGER) delete s.minimum;
    if (s.maximum === Number.MAX_SAFE_INTEGER) delete s.maximum;
  }
};

const stripMeta = (s: JsonSchema): JsonSchema => {
  const { $schema: _schema, $id: _id, ...rest } = s;
  return rest;
};

const sortKeys = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

/**
 * JSON Schema (2020-12) of every registered component, in INPUT mode: z.object() stays open
 * (responses may grow additively), z.strictObject() is closed (request bodies reject unknown keys).
 */
export const componentJsonSchemas = (): Record<string, JsonSchema> => {
  const out = z.toJSONSchema(componentRegistry, {
    uri: SCHEMA_URI,
    io: 'input',
    unrepresentable: 'throw',
    override: tidy,
  }) as { schemas: Record<string, JsonSchema> };
  return sortKeys(
    Object.fromEntries(
      Object.entries(out.schemas).map(([name, schema]) => [name, stripMeta(schema)]),
    ),
  );
};

const unwrapOptional = (schema: z.ZodType): { inner: z.ZodType; optional: boolean } =>
  schema instanceof z.ZodOptional
    ? { inner: schema.unwrap() as z.ZodType, optional: true }
    : { inner: schema, optional: false };

/** JSON Schemas for query parameter leaves: $ref when the leaf is a component, inline otherwise. */
const paramJsonSchemas = (leaves: readonly z.ZodType[]): Map<z.ZodType, JsonSchema> => {
  const registry = z.registry<{ readonly id: string }>();
  for (const [name, schema] of registeredComponents()) registry.add(schema, { id: name });
  const synthetic = new Map<z.ZodType, string>();
  for (const leaf of leaves) {
    if (componentNameOf(leaf) || synthetic.has(leaf)) continue;
    const id = `QueryParam${synthetic.size}`;
    synthetic.set(leaf, id);
    registry.add(leaf, { id });
  }
  const out = z.toJSONSchema(registry, {
    uri: SCHEMA_URI,
    io: 'output',
    unrepresentable: 'throw',
    override: tidy,
  }) as { schemas: Record<string, JsonSchema> };
  const result = new Map<z.ZodType, JsonSchema>();
  for (const leaf of leaves) {
    const name = componentNameOf(leaf);
    const id = synthetic.get(leaf);
    if (name) result.set(leaf, ref(name));
    else if (id && out.schemas[id]) result.set(leaf, stripMeta(out.schemas[id]));
  }
  return result;
};

/** Better Auth cookie names (cookiePrefix "arbio"; production prefixes them with "__Secure-"). */
export const STAFF_SESSION_COOKIE = 'arbio.session_token';
export const TWO_FACTOR_CHALLENGE_COOKIE = 'arbio.two_factor';

/** verifyTotp: challenge cookie (sign-in) OR the pre-enrolment session (enrolment). */
const TWO_FACTOR_BOOTSTRAP_SECURITY: readonly JsonObject[] = [
  { twoFactorChallenge: [] },
  { staffSession: [] },
];

const SECURITY: Readonly<Record<Audience, readonly JsonObject[]>> = {
  public: [],
  staff: [{ staffSession: [] }],
  guest: [{ guestBearer: [] }],
  service: [{ intakeHmac: [] }],
  intake: [{ intakeHmac: [] }],
  participant: [
    { guestBearer: [] },
    { intakeHmac: [], guestBearer: [] },
    { intakeHmac: [] },
    { staffSession: [] },
  ],
};

/** components.responses key per HTTP status (a Map: fixed keys, no prototype lookups). */
const ERROR_RESPONSES: ReadonlyMap<number, string> = new Map([
  [400, 'BadRequest'],
  [401, 'Unauthorized'],
  [403, 'Forbidden'],
  [404, 'NotFound'],
  [405, 'MethodNotAllowed'],
  [409, 'Conflict'],
  [412, 'PreconditionFailed'],
  [413, 'PayloadTooLarge'],
  [415, 'UnsupportedMediaType'],
  [422, 'UnprocessableContent'],
  [429, 'TooManyRequests'],
  [500, 'InternalError'],
  [501, 'NotImplemented'],
  [503, 'ServiceUnavailable'],
]);

const typesWithStatus = (status: number): ErrorType[] =>
  (Object.keys(ERROR_TYPES) as ErrorType[]).filter((t) => ERROR_TYPES[t] === status);

/** The error types an operation documents: derived from its shape plus its explicit `errors`. */
export const errorTypesOf = (op: OperationDef): readonly ErrorType[] => {
  const types = new Set<ErrorType>();
  const add = (...t: ErrorType[]) => {
    for (const x of t) types.add(x);
  };
  if (op.body || op.query) add('validation_failed', 'bad_request');
  if (op.paged) add('cursor_invalid');
  if (op.audience !== 'public') add('unauthenticated', 'forbidden', 'insufficient_scope');
  if (op.audience === 'staff' && op.mfaRequired !== false) add('mfa_required', 'not_staff');
  if (op.audience === 'guest') add('guest_token_invalid', 'guest_token_expired');
  if (op.audience === 'intake' || op.audience === 'service' || op.audience === 'participant') {
    add('signature_missing', 'signature_invalid', 'signature_timestamp_stale');
  }
  if (pathParamsOf(op.path).length > 0) add('not_found');
  if (idempotencyOf(op) === 'required') {
    add('idempotency_key_required', 'idempotency_in_progress', 'idempotency_key_reused');
  }
  if (op.ifMatch) add('version_conflict');
  if (op.demoOnly) add('demo_mode_disabled');
  add('rate_limited', 'internal_error', 'not_implemented');
  for (const e of op.errors ?? []) types.add(e);
  return [...types].sort();
};

const operationObject = (op: OperationDef, queryLeaves: Map<z.ZodType, JsonSchema>): JsonObject => {
  const parameters: JsonObject[] = [];
  for (const name of pathParamsOf(op.path)) {
    const schema = PATH_PARAMS[name];
    if (!schema) throw new Error(`${op.operationId}: no PATH_PARAMS entry for {${name}}`);
    parameters.push({
      name,
      in: 'path',
      required: true,
      schema: ref(requireComponent(schema, `${op.operationId} path {${name}}`)),
    });
  }
  for (const [name, raw] of Object.entries(op.query?.shape ?? {})) {
    const fieldSchema = raw as z.ZodType;
    const { inner, optional } = unwrapOptional(fieldSchema);
    const schema = queryLeaves.get(inner);
    if (!schema) throw new Error(`${op.operationId}: query ${name} has no schema`);
    const param: JsonObject = { name, in: 'query', required: !optional, schema };
    if (fieldSchema.description) param.description = fieldSchema.description;
    if (inner instanceof z.ZodArray) {
      param.style = 'form';
      param.explode = true;
    }
    parameters.push(param);
  }
  if (op.paged) {
    parameters.push({ $ref: '#/components/parameters/PageCursor' });
    parameters.push({ $ref: '#/components/parameters/PageLimit' });
  }
  if (op.success.stream) {
    parameters.push({ $ref: '#/components/parameters/StreamCursor' });
    parameters.push({ $ref: '#/components/parameters/LastEventId' });
  }
  const idempotency = idempotencyOf(op);
  if (idempotency === 'required')
    parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
  if (op.ifMatch) parameters.push({ $ref: '#/components/parameters/IfMatch' });

  const headers: JsonObject = { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } };
  if (op.success.etag) headers.ETag = { $ref: '#/components/headers/ETag' };
  if (op.success.status === 201) headers.Location = { $ref: '#/components/headers/Location' };
  if (idempotency === 'required') {
    headers['Idempotency-Replayed'] = { $ref: '#/components/headers/IdempotencyReplayed' };
  }

  const success: JsonObject = { description: op.summary, headers };
  if (op.success.stream) {
    success.description = `${op.summary}. text/event-stream; every frame's data is one JSON envelope {id, type, occurredAt, data} of the schema below.`;
    success.content = {
      'text/event-stream': {
        schema: ref(requireComponent(op.success.stream, `${op.operationId} stream`)),
      },
    };
  } else if (op.success.schema) {
    success.content = {
      'application/json': {
        schema: ref(requireComponent(op.success.schema, `${op.operationId} response`)),
      },
    };
  }

  const errorTypes = errorTypesOf(op);
  const statuses = [...new Set(errorTypes.map((t) => ERROR_TYPES[t]))].sort((a, b) => a - b);
  const responses: JsonObject = Object.fromEntries([
    [String(op.success.status), success],
    ...statuses.map((status) => {
      const name = ERROR_RESPONSES.get(status);
      if (!name) throw new Error(`no components.responses entry for HTTP ${status}`);
      return [String(status), { $ref: `#/components/responses/${name}` }];
    }),
    ['default', { $ref: '#/components/responses/Problem' }],
  ]);

  const operation: JsonObject = {
    operationId: op.operationId,
    tags: [op.tag],
    summary: op.summary,
  };
  if (op.description) operation.description = op.description;
  operation.security = op.twoFactorChallenge
    ? TWO_FACTOR_BOOTSTRAP_SECURITY
    : SECURITY[op.audience];
  if (parameters.length > 0) operation.parameters = parameters;
  if (op.body) {
    operation.requestBody = {
      required: true,
      content: {
        'application/json': { schema: ref(requireComponent(op.body, `${op.operationId} body`)) },
      },
    };
  }
  operation.responses = responses;
  operation['x-audience'] = op.audience;
  operation['x-required-scopes'] = [...op.scopes];
  operation['x-module'] = op.module;
  operation['x-idempotency'] = idempotency;
  const exemption = op.method === 'get' ? undefined : IDEMPOTENCY_EXEMPTIONS.get(op.operationId);
  if (exemption) operation['x-idempotency-exemption'] = exemption;
  if (op.audience === 'staff') operation['x-mfa-required'] = op.mfaRequired !== false;
  if (op.demoOnly) operation['x-demo-only'] = true;
  operation['x-error-types'] = [...errorTypes];
  return operation;
};

const problemResponse = (status: number | null, description: string): JsonObject => {
  const types = status === null ? [] : typesWithStatus(status);
  return {
    description: types.length > 0 ? `${description} (type: ${types.join(', ')})` : description,
    headers: { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } },
    content: { 'application/problem+json': { schema: ref('ProblemDetails') } },
  };
};

const STATUS_TEXT: ReadonlyMap<number, string> = new Map([
  [400, 'Bad request'],
  [401, 'Not authenticated'],
  [403, 'Forbidden'],
  [404, 'Not found'],
  [405, 'Method not allowed'],
  [409, 'Conflict'],
  [412, 'Precondition failed (If-Match version is stale)'],
  [413, 'Payload too large'],
  [415, 'Unsupported media type'],
  [422, 'Unprocessable content'],
  [429, 'Too many requests (see Retry-After)'],
  [500, 'Internal error'],
  [501, 'Not implemented yet'],
  [503, 'Service or adapter unavailable (see Retry-After)'],
]);

/** The complete OpenAPI 3.1 document of the v1 API. Deterministic (stable key order). */
export const buildOpenApiDocument = (): JsonObject => {
  const leaves: z.ZodType[] = [];
  for (const op of OPERATIONS) {
    for (const raw of Object.values(op.query?.shape ?? {})) {
      leaves.push(unwrapOptional(raw as z.ZodType).inner);
    }
  }
  const queryLeaves = paramJsonSchemas(leaves);

  const pathItems = new Map<string, Map<string, JsonObject>>();
  for (const op of OPERATIONS) {
    const item = pathItems.get(op.path) ?? new Map<string, JsonObject>();
    if (item.has(op.method))
      throw new Error(`duplicate route ${op.method.toUpperCase()} ${op.path}`);
    item.set(op.method, operationObject(op, queryLeaves));
    pathItems.set(op.path, item);
  }
  const paths = Object.fromEntries(
    [...pathItems].map(([path, item]) => [path, Object.fromEntries(item)]),
  );

  const responses: Record<string, JsonObject> = Object.fromEntries([
    ['Problem', problemResponse(null, 'Error (RFC 9457 problem details)')],
    ...[...ERROR_RESPONSES].map(([status, name]) => [
      name,
      problemResponse(status, STATUS_TEXT.get(status) ?? name),
    ]),
  ]);

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'Arbio Station API',
      version: CONTRACTS_VERSION,
      summary: 'The one API of Arbio Station (guest, staff, voice, copilot, webhooks, demo).',
      description: CONVENTIONS_MARKDOWN,
    },
    servers: [{ url: 'http://localhost:8787', description: 'Local development' }],
    tags: API_TAGS.map((t) => ({ name: t.name, description: t.description })),
    paths: sortKeys(paths),
    components: {
      schemas: componentJsonSchemas(),
      parameters: {
        IdempotencyKey: {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          description:
            'Required on every non-GET call (except the few operations marked x-idempotency-exemption). Same key + same body → the original response is replayed (Idempotency-Replayed: true). Same key + different body → 422 idempotency_key_reused. Concurrent duplicate → 409 idempotency_in_progress. Keys are scoped to tenant + principal and kept ≥ 24 h (turns: for the conversation lifetime).',
          schema: ref('IdempotencyKey'),
        },
        IfMatch: {
          name: 'If-Match',
          in: 'header',
          required: false,
          description: 'Case version from the ETag. Stale → 412 version_conflict.',
          schema: { type: 'string', pattern: '^"[0-9]+"$' },
        },
        LastEventId: {
          name: 'Last-Event-ID',
          in: 'header',
          required: false,
          description:
            'Resume after this stream cursor (sent automatically by EventSource on reconnect).',
          schema: ref('StreamCursor'),
        },
        StreamCursor: {
          name: 'cursor',
          in: 'query',
          required: false,
          description:
            'Resume after this stream cursor on first connect (Last-Event-ID wins if both are sent).',
          schema: ref('StreamCursor'),
        },
        PageCursor: {
          name: 'cursor',
          in: 'query',
          required: false,
          description: 'Opaque cursor from the previous page (meta.nextCursor).',
          schema: ref('PageCursor'),
        },
        PageLimit: {
          name: 'limit',
          in: 'query',
          required: false,
          description: 'Page size (default 50).',
          schema: { type: 'integer', minimum: 1, maximum: 200 },
        },
      },
      headers: {
        RequestId: {
          description: 'Request id (echoed or generated). Quote it in support requests.',
          schema: { type: 'string' },
        },
        ETag: {
          description: 'Entity version, e.g. "7". Send it back as If-Match.',
          schema: { type: 'string' },
        },
        Location: { description: 'URL of the created resource.', schema: { type: 'string' } },
        IdempotencyReplayed: {
          description:
            'true when this response is a replay of an earlier request with the same Idempotency-Key.',
          schema: { type: 'boolean' },
        },
      },
      responses,
      securitySchemes: {
        staffSession: {
          type: 'apiKey',
          in: 'cookie',
          name: STAFF_SESSION_COOKIE,
          description:
            'Better Auth session cookie (httpOnly, SameSite=Strict; "__Secure-" prefixed in production). Staff operations require a TOTP-verified session (x-mfa-required). Cookie-authenticated mutations must send an allowed Origin (CSRF guard).',
        },
        twoFactorChallenge: {
          type: 'apiKey',
          in: 'cookie',
          name: TWO_FACTOR_CHALLENGE_COOKIE,
          description:
            'Better Auth two-factor challenge cookie (signed, httpOnly, SameSite=Strict; "__Secure-" prefixed in production). Set by signInEmail instead of a session when the account has TOTP enrolled. Accepted ONLY by verifyTotp, which consumes it and sets staffSession. It is not a session and authorizes nothing else.',
        },
        guestBearer: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Guest token bound to one tenant + reservation + stay window with explicit guest:* scopes. Never in URLs.',
        },
        intakeHmac: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Arbio-Signature',
          description: [
            'Server-to-server signature v1 (per-client keys):',
            'X-Arbio-Key-Id: <key id>; X-Arbio-Timestamp: <unix seconds, ±300 s>;',
            'X-Arbio-Signature: v1=<hex HMAC-SHA256(secret, "v1:" + timestamp + ":" + METHOD + ":" + path?query + ":" + hex(SHA-256(raw body)))>.',
            'A signature is accepted once. The key id maps to a service (voice, web) or an external source (pms, iot, comms, vendor) and its scopes.',
            'Voice acting for a verified guest also sends that guest bearer token.',
          ].join(' '),
        },
      },
    },
  };
};
