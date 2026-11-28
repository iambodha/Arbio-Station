# W0 — Contracts report (one API + canonical domain contracts)

Agent: Devin (W0). Worktree `D:\Arbio-Station\.wt\w0-contracts`, branch `rb/w0-contracts` (base c3401bf).

## 0. Status

All five deliverables are done and verified (§3).

**NOT COMMITTED.** The repo pre-commit hook (`.githooks/pre-commit`) exits early with
`pre-commit: need Node v24.22.3 (found v22.23.2)`. This machine only has Node 22.23.2 and no nvm, so
every commit is blocked whatever the code looks like. Bypassing a hook (`--no-verify`) needs explicit
approval. I asked, the question was cancelled, so I did not bypass it. **All work is staged** (`git add -A`;
72 files, +31,130/−35). The manager can commit it as one commit, or in the split in §6, with
`git commit --no-verify` or on a Node 24 machine. The hook runs root `pnpm check`. I ran the equivalent
checks for the packages I touched (§3).

## 1. What I decided

**Source of truth = Zod in `packages/contracts`; the YAML is generated.**
- `docs/api/openapi.yaml` is produced by `pnpm --filter @arbio-station/contracts gen:openapi`:
  - components come from a Zod component registry (`z.toJSONSchema`, draft 2020-12);
  - paths come from one operation table (`src/api/operations.ts`).
- Tests fail if the YAML differs from the generator output, if the component names and `<Name>Schema`
  exports differ in either direction, if any `$ref` dangles, or if `apps/api` registers a different `/v1`
  route set.
- So "OpenAPI and Zod describe the same shapes" holds by construction, not only by name.
- Spec size: OpenAPI 3.1, **126 operations / 115 paths / 364 component schemas**.
- Validation: `redocly lint` (v2.79.0, run once via `pnpm dlx`, not added to the repo) reports
  **valid, 0 errors**. There are 8 warnings:
  - `no-unused-components` ×6: Tenant, RequestContext, Evidence, Audience, IdentityChallengeId and
    the MethodNotAllowed response. These are canonical but not yet referenced by any operation.
  - no license ×1.
  - localhost server ×1.

**Conventions** (ADR 0005, embedded in `info.description`, applied by the generator):
- **Paths:** `/v1`, plural nouns. Commands are `POST /v1/<res>/{id}/<verb>`.
- **JSON:** camelCase. Responses are open objects; request bodies are `z.strictObject`, so unknown keys get a 400.
- **IDs:**
  - `<prefix>_<8-40 [0-9a-z]>` is minted by Station: `cas_ prb_ inc_ act_ apr_ cnv_ trn_ evd_ src_ run_ tex_ res_ fbk_ evt_ job_ fup_ …`.
  - `<prefix>-<id>` is mastered by the PMS / data pack and passed through unchanged: `rsv- unt- prp- bld- cty- sml-`.
  - Legacy `cas-/act-/tsk-/nte-/sug-` + 12 hex are accepted until W3 migrates.
- **Time and money:** UTC timestamps with `Z`. Local stay dates always travel with an IANA time zone. Money is integer minor units plus currency.
- **Pagination:** cursor based, `{data, nextCursor}`.
- **Errors:** RFC 9457 `application/problem+json` with stable snake_case `type` codes (`ERROR_TYPES`, 40 codes).
- **Idempotency-Key** is required on every non-GET call. Only Better Auth credential exchange under
  `/v1/auth` is exempt: replaying a sign-in would replay a session. Turns use the key `<turnId>:<revision>`.
- **Concurrency:** `ETag`/`If-Match` on case commands; a stale version gets 412.
- **SSE frames:** `{id, type, occurredAt, data}`. Resume with `Last-Event-ID` or `?cursor=`.
- **Security schemes:**
  - `staffSession`: Better Auth cookie `arbio.session_token`, TOTP-verified.
  - `guestBearer`.
  - `intakeHmac` **v1**: per-client `X-Arbio-Key-Id`, and the signature covers timestamp, method,
    path+query and the body hash.
  - Voice acting for a verified guest sends HMAC + the guest bearer.
- **Every operation** carries `operationId`, `x-audience`, `x-required-scopes` (from a 56-scope catalogue),
  `x-module`, `x-idempotency`, `x-error-types`, and `x-mfa-required` for staff operations.

**Domain decisions:**
- **Naming:** `Problem` is the domain problem instance (A-015). The RFC 9457 shape is `ProblemDetails`, to avoid a name clash.
- **Case state machine (A-012):** `CASE_TRANSITIONS`, `canTransition()` and `CASE_STATE_REQUIREMENTS` (entry requirements).
  - `resolved` is reachable **only from `verifying`** and needs a `Resolution`.
  - Every non-terminal state can be cancelled; `resolved` and `failed` reopen to `investigating`.
  - `needs_human` requires an `Escalation`. Every non-terminal state requires a `nextEvent` (A-017).
- **Legacy mapping for W3:** `LEGACY_STATUS_MAPPING` + `mapLegacyStatus()`.
  - `fix_reported` and `resolved_pending_guest_notice` → `verifying`.
  - `closed` → `resolved`, with a human_override resolution.
  - `merged` → `cancelled(duplicate)`.
  - `awaiting_approval` → `needs_human(policy)`.
  - A test pins the mapping to `packages/tickets`' `CaseStatusSchema`.
- **Action lifecycle (A-008):** `ACTION_TRANSITIONS`.
  - `confirmed` is reachable only from `executing` or `unknown`, and needs an `ExecutionProof`: an adapter
    `ToolReceipt` or a typed `HumanAssertion`. There is no `action.executed` event.
  - `legacyActionState()` maps a system-run legacy "executed" to **unknown**, not confirmed.
- **Event catalogue:** 53 typed domain events, each with its own exported schema, e.g. `ActionExecutionConfirmedEventSchema`.
- **SSE frame unions:**
  - `ConversationStreamEvent`: the guest-safe stream for voice and web, using S2's types.
  - `AgentStreamEvent`: copilot answers and run progress.
  - `GuestStreamEvent`: guest portal updates.
  - `DomainEventFrame` (staff case stream) and `ChangeNoticeFrame` (staff firehose, ids only).
- **One action vocabulary on every stream.** S2's proposed names map to the A-008 names (table in ADR 0003):
  - `action.requested` → `action.proposed`
  - `action.pending` → `action.authorized` / `action.execution_started`
  - `action.confirmed` / `action.failed` / `action.unknown` → `action.execution_*`
- **Tool contract (A-007, P-003):**
  - `ToolDef` and `defineTool()`, which rejects contract violations, e.g. a non-idempotent tool with
    `safe_retry`, or a side-effecting tool without `idempotencyKeyOf`.
  - `ToolReceipt`, `ToolDescriptor`, and `TOOL_CATALOGUE`: all 21 legacy `ActionType`s classified exactly once, plus 5 read-only tools.
  - Payments and lock tools are never auto-run.
- **Escalation reasons (A-020):** the 8 from the blueprint plus `budget_exhausted` (A-026).
- **Runtime:** `RuntimeMode`, `AdapterMode`, `AdapterHealth`, `AdapterStatus` (with a single UI `label`),
  and `ALLOWED_ADAPTER_MODES`. There is no fallback from a live adapter to a simulator (ADR 0006).
- **Copilot:** it is a `staff_copilot` conversation bound to a case. The case-scoped `/copilot/*` routes are convenience routes over that.

## 2. Files

**New package `packages/contracts`** (`@arbio-station/contracts`, zod only). It is browser-safe: `src/`
type-checks under `tsconfig.browser.json` with `types: []`, and a test forbids any import that is not zod or relative.
- `src/registry.ts`: component registry; rule: component `N` ⇔ export `NSchema`.
- `src/primitives.ts`, `ids.ts`, `problem-details.ts`, `pagination.ts`, `scopes.ts`, `actor.ts` (Actor, ActorRef, **RequestContext**), `runtime.ts`.
- `src/case-state.ts`, `action-state.ts`, `escalation.ts`, `tools.ts`, `events.ts`.
- `src/entities/{stay,conversation,case,action,evidence,agent}.ts`: the R-005 entities.
  - Tenant, Guest, Reservation, Property, Unit.
  - Conversation, ConversationTurn, Attachment, DeliveryEvent, Handoff.
  - Problem, Case, Subticket, CaseNote, Incident, Followup.
  - Action, ToolExecution, Approval, PolicyDecision.
  - Source, Evidence, EvidenceLink.
  - AgentRun, AgentRunStep, Plan, Resolution, Feedback.
- `src/projections/guest.ts`:
  - GuestStay (no codes), GuestCase, GuestCaseDetail, GuestRequest, GuestNotification.
  - GuestBackupCodeRelease: the only response that carries a code.
  - GuestCard.
- `src/projections/staff.ts`:
  - OperationsRow, CaseWorkspace, EvidenceSource, ApprovalCard, AgentRunView.
  - EvidenceItem, TimelineItem, GuestActionNotice, and the history hits.
- `src/api/{bodies,pages,streams,operations,openapi,conventions}.ts`.
- `scripts/{gen-openapi,render}.ts`.
- `test/{openapi,state-machines,events-tools,shapes}.test.ts`.
- `package.json`, `tsconfig*.json`, `biome.json`, `vitest.config.ts`, `.gitignore`.
- Dependencies: dev deps `yaml@2.9.1` (published 2026-09-11) and `@arbio-station/tickets` (workspace, for the legacy-mapping tests).

**Generated spec:** `docs/api/openapi.yaml`.

**`apps/api` (no legacy route removed):**
- `src/v1/kit.ts`:
  - `op(operationId)` binds a request to its contract operation as `c.var.operation`. It throws at startup for an unknown id.
  - `notImplemented` answers 501 problem+json with `operationId`.
- `src/v1/router.ts`: `createV1Router` mounts one router per module.
- Module routers, `src/{platform,integrations,intake,conversations,cases,correlation,context,history,agent,policy,tools,jobs,verification,guest}/routes.ts`:
  - 14 modules: S1 §9 plus `platform` (system, auth, me, guest-links, audit, demo) and `integrations`.
  - They hold all 126 routes. Each module function takes `_deps: AppDeps`.
- `src/app.ts`: mounts `app.route('/v1', …)` and adds rate limits for `/v1/auth/*` and `/v1/guest/*`. Legacy routes untouched.
- `src/errors.ts`:
  - The root error handler and 404 handler are path-aware: everything under `/v1`, including errors from
    shared middleware, is problem+json. Legacy routes keep `{error:{code,message}}`.
  - Adds `problemResponse` and `PROBLEM_TYPE_OF` (legacy `ApiErrorCode` → v1 `type`).
- `src/security/origin.ts`: CORS now allows `Idempotency-Key`, `If-Match` and `Last-Event-ID`, and exposes `ETag`, `Location` and `Idempotency-Replayed`.
- `test/v1-routes.test.ts`: the E-010 guard (7 tests):
  - every spec method+path is registered, and nothing extra is mounted under `/v1`;
  - every operation answers 501 `application/problem+json` with `type: not_implemented` and **its own operationId**;
  - an unknown `/v1` path gets 404 problem+json;
  - legacy `/health`, `/me` and legacy 404 are unchanged;
  - the CORS preflight allows the new headers.
- `package.json`: adds the `@arbio-station/contracts` dependency and the `yaml` dev dependency.

**Docs:**
- `docs/adr/0001-layers-and-authority.md`
- `docs/adr/0002-case-problem-incident.md`
- `docs/adr/0003-action-lifecycle-and-receipts.md`
- `docs/adr/0004-durable-jobs.md`
- `docs/adr/0005-api-conventions.md`
- `docs/adr/0006-runtime-modes.md`
- `docs/architecture/ownership.md`: one owner per folder, the public interface of each module, and the rules for changing the shared contract.

**Other:**
- `Dockerfile`: copies and builds `packages/contracts` and copies its `dist` into the runtime image (without this, the image build breaks).
- `pnpm-lock.yaml`: new importer, `yaml@2.9.1`, and the vite peer suffix `(yaml@2.9.1)`. No other version changed.

## 3. Commands run and results (Node 22.23.2, pnpm 10.30.3)

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile`, then `pnpm install` (after adding deps) | OK. Root `prepare` re-set `core.hooksPath=.githooks`, which was already the value. |
| `pnpm --filter @arbio-station/contracts check` (typecheck incl. browser config + biome + vitest) | typecheck clean; biome: 40 files, no fixes; **4 files, 47 tests passed** |
| `pnpm --filter @arbio-station/contracts gen:openapi`, then `git diff --quiet docs/api/openapi.yaml` | regenerating is a no-op (the committed file is fresh) |
| `pnpm --filter @arbio-station/api typecheck` | clean |
| `pnpm --filter @arbio-station/api lint` | 93 files, no errors |
| `vitest run --hookTimeout=120000 --testTimeout=60000 --maxWorkers=2` (apps/api) | **22 files, 158 tests passed** (151 existing + 7 new) |
| `pnpm -r --filter contracts --filter tickets --filter api build` | OK. The built `dist` loads in plain Node (126 operations, 364 components). |
| `pnpm -r --filter tickets --filter api-client --filter api build` (the current root `build`) | **fails**: `Cannot find module '@arbio-station/contracts'` (contracts `dist` is not built). See §5.1. |
| `pnpm --package=@redocly/cli@2.79.0 dlx redocly lint docs/api/openapi.yaml` | "Your API description is valid", 8 warnings (§1) |
| `git commit` | blocked by the pre-commit Node-version check (§0) |

Not run: the Docker build (no Docker here); voice and web checks (I did not touch them).

## 4. How other agents use it
- **Import:** `import { CaseSchema, canTransition, OPERATIONS, … } from '@arbio-station/contracts'`.
  The workspace resolves to `src/` through the `source` condition.
- **Implementing a route:** in the module's `routes.ts`, replace `notImplemented`.
  - Keep `op('<id>')` first in the chain.
  - Read `c.var.operation` for audience, scopes and idempotency.
- **Changing the API:** edit `packages/contracts/src/api/operations.ts` and/or the schemas, run
  `gen:openapi`, add or remove the route, and commit all of that together.
- **api-client:** `OPERATIONS` gives operationId → method, path, body schema and response schema, so a typed client can be built from it.

## 5. Open questions / follow-ups for the manager
1. **Root scripts** (I did not edit root `package.json`): `build`, `typecheck`, `lint` and `test` must include
   `@arbio-station/contracts`, ideally via `-r` (W-tooling). Without it, the root `build` fails today (§3).
2. **Pre-commit hook vs Node 22.** Either allow `>=22`, or have whoever has Node 24 commit. W-tooling owns this.
3. **Lockfile overlap.** W-tooling may also touch `pnpm-lock.yaml`. Resolve any conflict by re-running `pnpm install`.
4. **Better Auth under `/v1/auth`.**
   - The spec includes `/v1/auth/*`, but Better Auth's `basePath` is `/auth`. Moving it, or proxying
     `/v1/auth/*` to it, is a platform/security decision.
   - Until then, only the legacy `/auth/*` works; the v1 auth routes return 501.
5. **Authorization is not enforced on `/v1` yet.** Every route returns 501 to everyone, so there is no data exposure.
   - Proposal: one `authorize(c.var.operation)` middleware inside `op()` (security owner).
   - It needs the role → scope matrix (`scopesFor`, SEC-002) and the v1 HMAC verifier, which are not written yet.
6. **Tenant.** `TenantId` (`ten_…`) is defined, but nothing issues one yet. W1 and the security owner must decide
   how the data pack's `organisationId` maps to a tenant.
7. **Legacy voice token issuance.** It (`POST /intake/guest-token`) is deliberately not in v1; it is
   superseded by `POST /v1/conversations/{id}/identity`. The legacy route stays until voice migrates.
8. **Proposed owners in `ownership.md`.** W3 owns 8 API folders (suggested split W3a/W3b inside). I proposed W4
   for the conversations server module. Please confirm or re-map.
9. **OpenAPI.** The spec has no `license` and only a localhost server (redocly warnings). Add them when hosting is known.
   OpenAPI 3.1 has no per-event schema for SSE, so the frame union is documented as the `text/event-stream` schema.

## 6. Suggested commit split (if the manager wants small commits)
1. `packages/contracts/**`, `docs/api/openapi.yaml`, `pnpm-lock.yaml`, `apps/api/package.json`
2. `apps/api/src/{v1,platform,integrations,intake,conversations,cases,correlation,context,history,agent,policy,tools,jobs,verification,guest}/**`, plus `apps/api/src/{app,errors}.ts`, `apps/api/src/security/origin.ts`, `apps/api/test/v1-routes.test.ts`, `Dockerfile`
3. `docs/adr/**`, `docs/architecture/ownership.md`

End each message with `Co-Authored-By: Devin W0 (via Arbio orchestrator)`.
