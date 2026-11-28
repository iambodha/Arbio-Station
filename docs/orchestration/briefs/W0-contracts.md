# Brief W0 — The single API contract + canonical domain contracts (BLOCKING foundation)

Worktree: `D:\Arbio-Station\.wt\w0-contracts`, branch `rb/w0-contracts` (from `rebuild` = origin/integration c3401bf).
Commit in small steps on this branch. Do NOT push. Other agents will build every layer against what you write,
so precision and consistency matter more than volume. Design only + compilable types + route skeleton:
do not implement business logic.

## Read first (survey reports — they are accurate and detailed)
- `D:\Arbio-Station\orchestration\reports\S1-core.md` (backend: every current route, domain model, defects, §9 module boundaries — ADOPT §9)
- `D:\Arbio-Station\orchestration\reports\S2-voice.md` (voice: "Minimal contract voice needs from the central API" — ADOPT)
- `D:\Arbio-Station\orchestration\reports\S3-web.md` (guest + staff needs, projections GuestStay/OperationsRow/CaseWorkspace/EvidenceSource/AgentRun)
- `D:\Arbio-Station\orchestration\ARCHITECTURE_PLAN.md` ("Integration discipline")
- Blueprint `D:\Arbio-Station\orchestration\blueprint.md`: "Required workflow contracts" table and checklist R-005, R-006, A-007, A-008, A-012, A-015, A-019, A-020, V-003, S-*, G-005, D-005, D-013, SEC-001, SEC-002.
- If present: `D:\Arbio-Station\orchestration\reports\S6-arbio-stack.md` (company stack; align naming/conventions if it says anything about API style).

## Deliverables
1. **`docs/api/openapi.yaml`** — OpenAPI 3.1, the ENTIRE v1 surface of the one API (`apps/api`), grouped by tag:
   - `system` (health/readiness, runtime mode + integration status per adapter — R-006/I-011),
   - `auth` (keep Better Auth + TOTP routes), `me`,
   - `conversations` (voice/web/staff channels: create, turns with `Idempotency-Key` + `turnId`/revision → 202 ACK, events SSE with cursor, status snapshot, identity challenge, attachments, delivery-events, handoff, end — exactly S2's contract),
   - `cases` (list as operations-table rows with filters/sort/cursor — S-001..S-003; get workspace payload — S-004/S-007; timeline; problems; commands: claim/release/handover/accept/decline/escalate/confirm-fix/complete-subticket/cancel/reopen/notes — all the commands S1 says are unreachable),
   - `problems` and `incidents` (problem_id ≠ case_id ≠ incident_id; link/unlink with explanation — A-015/A-016),
   - `actions` + `approvals` (lifecycle ActionProposed→Authorized→ExecutionStarted→Confirmed|Failed|Unknown; approval card shape A-019; approve/modify/reject/take-over),
   - `agent` (agent runs: start investigation, copilot messages for a case (SSE), run trace — S-008/S-011/O-002),
   - `evidence` (`GET /v1/sources/{sourceId}` with provenance; ranked evidence for a case — D-005/D-013/S-005),
   - `history` (search historical resolutions/conversations), `feedback` (staff corrections — D-015),
   - `guest` (guest-safe projections only: stay, cases, case detail, requests, notifications, backup-code — G-005),
   - `intake` (HMAC server-to-server: external events/IoT/PMS webhooks — keep, versioned),
   - `buildings`/`properties`, `audit`, `learning`, `demo` (demo-mode only).
   Conventions (decide once, document in the spec's `info.description`, apply everywhere): `/v1` prefix; plural
   resource nouns; camelCase JSON (matches the existing TS code); string IDs with type prefixes (`cas_`, `prb_`, `inc_`,
   `act_`, `cnv_`, `trn_`, `evd_`, `run_`); cursor pagination `?cursor=&limit=` → `{data, nextCursor}`; errors RFC 9457
   `application/problem+json` with stable `type` codes; `Idempotency-Key` required on every non-GET mutation; ISO-8601 UTC;
   SSE event envelope `{id, type, occurredAt, data}` with replay via `Last-Event-ID`; security schemes `staffSession`,
   `guestBearer`, `intakeHmac`. Every operation has `operationId`, required scopes (`x-required-scopes`), and audience.
2. **`packages/contracts`** (new workspace package `@arbio-station/contracts`, browser-safe, zod only, NO node imports):
   - Canonical entities (R-005): Tenant, Guest, Reservation, Property, Unit, Conversation, ConversationTurn, Problem, Case,
     Incident, Action, ToolExecution, Evidence, EvidenceLink, Approval, Resolution, AgentRun, Feedback, RequestContext
     `{tenantId, actor, scopes, correlationId}`.
   - Case state machine (A-012): `new → investigating → executing → waiting → needs_human → verifying → resolved | failed | cancelled`
     with an explicit transition table + `canTransition()`; provide a documented mapping from the CURRENT
     `packages/tickets` statuses (S1 §3) so W3 can migrate.
   - Event catalogue (A-008): typed discriminated union incl. `action.proposed/authorized/execution_started/
     execution_confirmed/execution_failed/execution_unknown`, `turn.accepted`, `case.linked`, `approval.required`,
     `handoff.required`, `run.*` (match S2's SSE types).
   - Tool contract (A-007): `ToolDef` (id, inputSchema, resultSchema, requiredScopes, sideEffect none|idempotent|non_idempotent,
     timeoutMs, retryClass, automationTier safe_auto|auto_notify|approval|human_only|forbidden — P-003) and `ToolReceipt`
     (adapterMode simulated|sandbox|live, providerRef, receivedAt).
   - Escalation reasons (A-020), RuntimeMode + AdapterStatus (R-006/I-011), Problem+json error, Page<T>, projections:
     GuestStay, GuestCase, OperationsRow, CaseWorkspace, EvidenceSource, ApprovalCard, AgentRunView.
   - The OpenAPI schemas and the zod schemas MUST describe the same shapes. Add a unit test that checks every
     `components.schemas` name in openapi.yaml has a same-named zod export (and vice versa for projections).
3. **Route skeleton in `apps/api`**: `apps/api/src/v1/router.ts` mounting one router per module folder from S1 §9
   (`apps/api/src/{intake,conversations,cases,correlation,context,history,agent,policy,tools,jobs,integrations,verification,guest}/routes.ts`),
   each route registered with its path + method from the spec and returning `501 problem+json {type:"not_implemented"}`.
   Mount under `/v1` in `apps/api/src/app.ts` WITHOUT removing any existing (legacy) route. Add a test that every
   openapi operation is registered (method+path) — this is the "one API" guard (E-010).
4. **ADRs** `docs/adr/0001-layers-and-authority.md` (four layers; one planner; voice = interface only),
   `0002-case-problem-incident.md`, `0003-action-lifecycle-and-receipts.md`, `0004-durable-jobs.md`,
   `0005-api-conventions.md`, `0006-runtime-modes.md`. Short, decisive.
5. **`docs/architecture/ownership.md`**: for each module folder, which future workstream owns it and its public
   interface — so parallel agents never edit the same files.

## Constraints
- Do not edit root `package.json` (the manager/tooling agent will add the filter). `pnpm-workspace.yaml` may need no change; check.
- Keep `pnpm --filter @arbio-station/contracts test typecheck` and `pnpm --filter @arbio-station/api typecheck` green.
  API tests: run with `--hookTimeout=120000` (PGlite is slow under load).
- Report → `D:\Arbio-Station\orchestration\reports\W0-contracts.md`: what you decided, file list, commands run + results,
  open questions.
