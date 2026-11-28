/** Rendered into openapi.yaml `info.description`. Decided in ADR 0005; the generator enforces it. */
export const CONVENTIONS_MARKDOWN = `The single API of Arbio Station. Guest web, staff workspace, voice, copilot, webhooks and demo controls all use THIS surface; there is no second API (ADR 0001, 0005).

GENERATED from packages/contracts (Zod). Do not edit the YAML: change packages/contracts/src and run \`pnpm --filter @arbio-station/contracts gen:openapi\`. Tests fail when the YAML, the Zod schemas or the registered routes drift (E-010).

## Conventions (ADR 0005)

- **Base path** \`/v1\`. Plural resource nouns (\`/v1/cases/{caseId}\`). State-changing commands that are not CRUD are \`POST /v1/<resource>/{id}/<verb>\` (e.g. \`/claim\`, \`/confirm-fix\`).
- **JSON** is camelCase. Responses are open objects: clients MUST ignore unknown fields (additive changes are non-breaking). Request bodies are closed: unknown fields are rejected with 400 \`validation_failed\`.
- **Ids** are strings with a type prefix. \`<prefix>_<8-40 [0-9a-z]>\` is minted by Station (\`cas_\`, \`prb_\`, \`inc_\`, \`act_\`, \`apr_\`, \`cnv_\`, \`trn_\`, \`evd_\`, \`src_\`, \`run_\`, ...). \`<prefix>-<id>\` is mastered by the system of record (PMS / data pack: \`rsv-\`, \`unt-\`, \`prp-\`, \`bld-\`) and passed through. Legacy \`cas-\`/\`act-\` + 12 hex are accepted until the case-core migration.
- **Time** is ISO-8601 UTC with \`Z\` (\`2026-11-28T09:00:00.000Z\`). Stay dates/times are local to the property and always come with its IANA time zone. Money is integer minor units + ISO 4217 currency.
- **Pagination**: \`?cursor=&limit=\` → \`{ "data": [...], "meta": { "nextCursor": "..." | null, "limit": 50, "hasMore": true | false } }\`. Cursors are opaque. Default limit 50, max 200. Single-resource responses stay bare objects.
- **Errors**: RFC 9457 \`application/problem+json\` (\`ProblemDetails\`) with a stable snake_case \`type\` code (\`ErrorType\`). Clients branch on \`type\`. Validation errors list paths, never input values. Every response carries \`X-Request-Id\`.
- **Idempotency**: \`Idempotency-Key\` is REQUIRED on every non-GET call (exception: Better Auth credential exchange under \`/v1/auth\`). Same key + same body replays the original response (\`Idempotency-Replayed: true\`); same key + different body → 422 \`idempotency_key_reused\`; still running → 409 \`idempotency_in_progress\`. Conversation turns use \`<turnId>:<revision>\`; intake uses the source event id.
- **Concurrency**: case commands accept \`If-Match: "<version>"\` (ETag of GET /v1/cases/{caseId}); stale → 412 \`version_conflict\`. Invalid state-machine moves → 409 \`invalid_transition\`.
- **Async work**: \`202 Accepted\` means durably stored and processing, never "done". Outcomes arrive as events (an action is only confirmed by a receipt or an explicit human assertion).
- **Streams**: Server-Sent Events. Each frame has \`id: <cursor>\`, \`event: <type>\` and \`data: {"id","type","occurredAt","data"}\`. Resume with \`Last-Event-ID\` (or \`?cursor=\` on first connect); replay never re-runs actions; dedupe by \`id\`. Frames additionally carry eventId = id plus resource/action derived from the dotted type (change notices use data.eventType). Keep-alive comment every 15 s.
- **Security**: \`staffSession\` (Better Auth cookie + TOTP), \`twoFactorChallenge\` (Better Auth challenge cookie set by the password step of a TOTP-enrolled account; accepted only by \`verifyTotp\`, which also accepts the pre-enrolment \`staffSession\`), \`guestBearer\` (reservation-bound guest token), \`intakeHmac\` (per-client signed server-to-server calls; voice may add the guest bearer to act for a verified guest). Every operation declares \`x-audience\`, \`x-required-scopes\` (all required) and \`x-module\` (owning apps/api module).
- **Tenancy**: the tenant comes from the credential, never from the request. Every row and every request context carries \`tenantId\` (SEC-001).
- **Guest safety**: \`guest\` operations and conversation streams return server-side guest-safe projections only. Access codes appear only in \`POST /v1/guest/backup-code\`.
- **Runtime mode**: \`GET /v1/system/health\` tells every UI whether it runs against \`simulation\`, \`sandbox\` or \`live\`; every receipt records its adapter mode (R-006, ADR 0006).
`;
