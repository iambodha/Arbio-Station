# Ownership map (who edits what)

Parallel agents must never edit the same files. Each folder below has **one** owning workstream.
Others consume its public interface (the folder's `index.ts`, once it exists) and the shared types in
`@arbio-station/contracts`; they never import another module's internals. Need a change in a folder you
do not own? Put the request in your report; the manager routes it.

Workstream names follow `orchestration/ARCHITECTURE_PLAN.md` (W1 evidence, W2 intelligence,
W3 operations, W4 voice, W5 staff UI, W6 guest portal, W7 evals, W-tooling). "Integration" is the
integration/manager agent that owns the `rebuild` merge queue. Owners marked *proposed* are W0's
recommendation; the manager may re-assign, but keep one owner per folder.

## Shared contract (changes need a reviewed, single commit)

| Path | Owner | Rule |
|---|---|---|
| `packages/contracts/**` | Integration (authored by W0) | Any workstream may propose a change. A change = contracts + regenerated `docs/api/openapi.yaml` + route registration, in one commit, with `pnpm --filter @arbio-station/contracts check` green. Additive changes (new optional field, new event type, new operation) are cheap; renames/removals are breaking and need a migration note. |
| `docs/api/openapi.yaml` | generated | Never edited by hand: `pnpm --filter @arbio-station/contracts gen:openapi`. |
| `docs/adr/*` | author of the decision | Next free number; never rewrite an accepted ADR, supersede it. |
| `apps/api/src/app.ts` | Integration | W0 added the `/v1` mount and `/v1` rate limits. Modules wire themselves inside their own `routes.ts`, not here. |
| `apps/api/src/v1/{router,kit}.ts` | Integration | `op()` binds a request to its contract operation; the future `authorize(operation)` / idempotency middleware is added here once, by the platform/security owner. |
| `apps/api/src/errors.ts`, `security/**`, `auth/**`, `logging/**`, `env.ts` | Platform / security (*proposed*: W-tooling with security review) | `/v1` errors are problem+json (`problemResponse`). |
| root `package.json`, `pnpm-lock.yaml`, CI, `Dockerfile`, `.githooks` | W-tooling | Lockfile conflicts are resolved by re-running `pnpm install`. |

## API modules (`apps/api/src/<module>/routes.ts`, `x-module` in the spec)

Each `routes.ts` already registers every operation of its module with `op('<operationId>')` and a
`notImplemented` placeholder (501 problem+json). Implement by replacing the placeholder; never add a
route that is not in the contract (`apps/api/test/v1-routes.test.ts` fails).

| Module | Owner (*proposed*) | Operations | Public interface (sketch, all take `RequestContext`) | Uses |
|---|---|---|---|---|
| `platform/` | Integration (auth parts: security review; audit reads delegate to W1) | system health/readiness/runtime/openapi, `/v1/auth/*`, `/v1/me`, `/v1/guest-links`, `/v1/audit/*`, `/v1/demo/*` (18) | — (HTTP only) | Better Auth, guest tokens, event store `verifyChain`, demo runner |
| `intake/` | W3 operations | `/v1/intake/*` (5) | `recordIntake(ctx, signal) → IntakeAck` (persist + idempotency, then hand to correlation) | evidence store, `correlation`, `jobs` |
| `conversations/` | W4 voice & channels (server side of the S2 contract) | `/v1/conversations/*`, `/v1/attachments/{id}` (13) | `openConversation(ctx, req) → ConversationCreated`; `acceptTurn(ctx, id, turn, key) → TurnAck` (turn + idempotency record in one transaction, then `turn.accepted` + `planner_run` job); `conversationStream(ctx, id, after) → AsyncIterable<ConversationStreamEvent>`; identity challenge; attachments; delivery receipts; handoff/end | W1 storage, `correlation`, `agent` (via jobs), `policy` (identity/disclosure) |
| `cases/` | W3 operations | list/workspace/timeline/case events/firehose, case commands, notes, subtickets, agent-mode, saved views (20) | `CaseService.execute(ctx, caseId, command, { ifMatch }) → CaseCommandResult` (only writer of case state; wraps `packages/tickets` decide/evolve); projections `operationsRows(query)`, `workspace(caseId)`, `timeline(caseId, cursor)`, `guestCaseOf(case)` | `packages/tickets`, W1 event store, `policy` |
| `correlation/` | W3 operations | case problems link/unlink, problems, incidents (12) | `correlate(ctx, turnOrSignal) → { problemId, caseId, incidentId, decision: new_problem \| same_problem \| related, explanation }`; `moveProblem`, `markDuplicate`, `linkIncidentCase`, `unlinkIncidentCase` | `context` (retrieval), `cases` |
| `context/` | W1 evidence | `/v1/sources/{id}`, case evidence, properties, units, reservations (8) | `getSource(ctx, sourceId) → EvidenceSource`; `rankEvidence(ctx, caseId, q) → Page<EvidenceItem>`; `retrieve(ctx, query) → Evidence[]` (visibility filtered before return, D-011); stay/property reads on SQL (`ArbioDataSource` re-implemented) | W1 schema/importer |
| `history/` | W1 evidence | `/v1/history/*`, `/v1/feedback` (4) | `searchResolutions`, `searchConversations`, `recordResolution(resolution)`, `recordFeedback(feedback)` (never touches policy, A-023) | W1 schema |
| `agent/` | W2 intelligence | agent runs, run trace/stream, case copilot (8) | `assembleContext(ctx, { caseId \| problemId, role, purpose }) → ContextSnapshot` (the context assembler lives here and calls `context`/`history`); `plan(snapshot, trigger, budget) → Plan` (LLM primary, `rules@1` fallback via `guardPlanner`); `startRun(ctx, …) → AgentRun`; copilot turns | `context`, `history`, `tools` (proposals only), `cases` |
| `policy/` | W3 operations | approvals, learning (10) | `authorize(ctx, { tool, input, case }) → PolicyDecision` (also `policy.evaluated`); `scopesFor(principal) → Scope[]` (role → scope matrix, SEC-002); `decideApproval(ctx, approvalId, decision)` | `packages/tickets/src/config`, `cases` |
| `tools/` | W3 operations | `/v1/tools/*`, `/v1/actions/*` (9) | registry `getTool(id) → ToolDef` (`defineTool` from contracts); `proposeAction(ctx, intent) → Action`; lifecycle per `ACTION_TRANSITIONS` | `policy`, `jobs`, `integrations` |
| `jobs/` | W3 operations | case follow-ups (3) | `enqueue(job)`, `schedule(caseId, at, kind)`, worker loop (`FOR UPDATE SKIP LOCKED`, leases; ADR 0004) | Postgres |
| `integrations/` | W3 operations | `/v1/integrations*` (2) | `AdapterRegistry.for(capability) → Adapter { mode, health, invoke(tool, input, idempotencyKey) → ToolReceipt, reconcile(providerRef) }` (simulator per capability first; ADR 0006) | provider SDKs |
| `verification/` | W3 operations | confirm-fix, resolutions (3) | `verify(ctx, caseId, problemId, claim) → Resolution` via per-problem-type verifiers (A-021) | `cases`, `context` |
| `guest/` | W6 guest portal | `/v1/guest/*` (11) | guest-safe projections only (`GuestStay`, `GuestCase`, ...); replies/requests become conversation turns via `conversations` | `cases` (`guestCaseOf`), `context`, `conversations` |

W3 owns many folders; if it is split, split along these folders (e.g. W3a `cases`, `correlation`,
`verification`, `policy`; W3b `tools`, `jobs`, `integrations`, `intake`).

## Other folders

| Path | Owner (*proposed*) | Notes |
|---|---|---|
| `apps/api/src/db/**`, `apps/api/src/store/**`, `apps/api/drizzle/**`, `apps/api/src/data/import/**` | W1 evidence | Schema with `tenant_id` everywhere (SEC-001), importer (D-002), evidence/provenance tables. |
| `apps/api/src/station/**`, `apps/api/src/stream/**` (legacy) | W3 operations | Migrate behind `/v1`, then delete with their legacy routes. |
| `packages/tickets/**` | W3 operations | Pure case core; gains `problem_id`, new states (`LEGACY_STATUS_MAPPING`), receipt events. |
| `packages/api-client/**` | W-tooling or Integration | Typed from `OPERATIONS` (operationId → method/path/body/response). |
| `apps/voice/**` | W4 voice | Interface only (ADR 0001): turns + stream; remove local ticket authority. |
| `apps/web/src/staff/**` | W5 staff UI | Operations table, case workspace, copilot panel against `/v1`. |
| `apps/web/src/` guest parts (screens, clients) | W6 guest portal | Remove bundled data pack (G-004); use `/v1/guest/*`. |
| `evals/**` | W7 evals | Scenarios S01-S14, contract-level acceptance tests. |
