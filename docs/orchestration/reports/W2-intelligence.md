# W2 — Intelligence layer: LLM gateway, context assembler, ONE central planner, runs, copilot, turn interpretation

Agent: Devin (W2). Worktree `D:\Arbio-Station\.wt\w2-intelligence`, branch `rb/w2-intelligence` (base `f765b94`).
Not pushed. All code is framework-agnostic services (no routes touched, no Hono/Express imports in my folders).

## TL;DR

- **New `apps/api/src/llm/`** — provider-agnostic gateway: `generateStructured(schema, messages, opts)` with Gemini
  (`@google/genai@3.6.1`, same as voice) and OpenAI (`openai@7.61.0`) adapters, per-task model policy, timeouts,
  bounded retries/backoff, primary→fallback, token + cost accounting per attempt, and a deterministic **FakeProvider**
  used by every test. No keys ⇒ `status.available=false` with a reason, never a startup failure.
- **New `apps/api/src/agent/`** (except `routes.ts`, untouched) — the ONE planner and everything around it:
  `assembleContext` → `ContextSnapshot`; `interpretTurn` (V-009); `plan()` = LLM primary + `guardPlan` + **`rules@1`
  fallback, visibly `degraded`**; budget (A-026); citation validator (A-024); contradiction detection (A-025);
  prompt-injection posture (SEC-009); allowlisted tool inputs (SEC-010); agent runs with contract `AgentRun` /
  `AgentRunStep` trace + `AgentStreamEvent` iterator + `run.*` domain events (O-002); case copilot (S-008).
- Planner **proposes only**: it never executes, never sets tiers/approvers. Proposals go to an `ActionProposalPort`
  (W3b `tools.proposeAction`), then policy decides (A-006).
- **No contract changes. No changes to `packages/tickets`.** (Reason under "Design decisions".)
- Tests: **7 new files, 66 tests**, all FakeProvider / in-memory, no network. `pnpm verify`: build, typecheck, lint
  all green; tests green except 2 **pre-existing, load-dependent** 20 s timeouts in `apps/api/test/review-fixes.test.ts`
  (same two tests W-tooling-fix1 reported; untouched by me). Details in "Verification".

## Files

### `apps/api/src/llm/` (gateway, A-005)
| File | What |
|---|---|
| `types.ts` | `LlmProvider { id; generateStructured<T>(schema, messages, opts) }`, `LlmTask = plan \| interpret_turn \| copilot_answer`, `CompletionRequest/Response` (low-level adapter contract). |
| `structured.ts` | `createStructuredProvider(id, complete)`: zod → JSON Schema (`z.toJSONSchema`), timeout + caller abort, code-fence tolerant JSON parse, **schema validation of model output** (`invalid_output` on mismatch). |
| `gemini.ts` | `createGeminiProvider({apiKey, client?})`: `models.generateContent` with `systemInstruction`, `responseMimeType: application/json`, `responseJsonSchema`, `abortSignal`; drops thought parts; usage = prompt / candidates+thoughts tokens. |
| `openai.ts` | `createOpenAiProvider({apiKey, client?})`: Chat Completions, `response_format: json_schema`, SDK `maxRetries: 0` (retries are ours). |
| `fake.ts` | `createFakeProvider(responder)`, `createScriptedProvider([...])`, `fakeRaw(text)`, `fakeError(code)`, `fakeHang()`; records `calls[]` incl. full prompt; deterministic usage (chars/4). |
| `policy.ts` | `TASK_POLICY` (tier reasoning/fast, timeoutMs, retries, temperature, maxOutputTokens, promptTemplateId), `DEFAULT_MODELS` (gemini-2.5-pro/flash, gpt-4.1/-mini), `PRICE_USD_PER_MTOK` (**estimates**), `costMicrosOf`, `moneyOfMicros`. |
| `gateway.ts` | `createLlmGateway({primary, fallback, policy, sleep, backoffMs})` → `{status, policy, modelFor(task), generate(call)}`; `beforeAttempt` (budget hook) / `afterAttempt` (accounting); `LlmGatewayError {code: unconfigured \| exhausted \| aborted, attempts, lastErrorCode}`. |
| `errors.ts` | `LlmError` (codes timeout, aborted, rate_limited, unavailable, auth, bad_request, invalid_output, provider_error), `classifyError` (HTTP status → code). Messages redacted (log redactor + `sk-…`/`AIza…` key shapes), ≤500 chars. |
| `config.ts` | `createLlmGatewayFromEnv(env, factories?)` (see Env below). |

### `apps/api/src/agent/` (intelligence)
| File | What |
|---|---|
| `ports.ts` | `CaseReadPort` (W3a), `ContextPort` + `HistoryPort` (W1), `ToolInputValidator` + `ActionProposalPort` (W3b), `RunEventSink` (W1 event store). All take `RequestContext`, return contract types (`Case`, `Problem`, `Action`, `Incident`, `ConversationTurn`, `Reservation`, `Unit`, `Property`, `EvidenceItem`, `HistoricalResolutionHit`, `HistoricalConversationHit`, `ToolCallIntent`, `DomainEvent`). |
| `fakes.ts` | In-memory `createFakeCasePort/ContextPort/HistoryPort`, `createRecordingActionPort` (tenant-scoped, drop `secret`). |
| `snapshot.ts` | `ContextSnapshotSchema` (zod; internal type, not a contract component), `ROLE_VISIBILITY`, `citableIds`. |
| `assembler.ts` | `createContextAssembler({cases, context, history})` → `assembleContext(ctx, {subject, role, purpose, query}, hooks)`; `detectContradictions`. |
| `sanitize.ts` | `sanitizeText` (secret-label masking + log redactor + delimiter neutralizing), `looksLikeInjection`. |
| `prompts.ts` | Templates `plan@1`, `interpret_turn@1`, `copilot@1`; instructions only in system message; data in one `<station_data>` JSON block. |
| `plan-guard.ts` | `PlannerOutputSchema` (= contract `PlanSchema` + `claims[]`, intents with loose citation strings), `guardPlan`, `validatePlanOutput`, `inputProblem` (SEC-010). |
| `rules-planner.ts` | `planWithRules` = **`rules@1`** over the snapshot + interpretation; guest-safe en/de/it/fr templates that never claim an action happened. |
| `interpretation.ts` | Turn-interpretation contract (`TurnInterpretationOutputSchema`, `INTENT_KINDS`) + deterministic `interpretTurnRules` (clause splitting, negation, multi-intent, en/de/it/fr lexicon reusing vocabulary from `apps/voice/packages/triage/src/system-one.ts`). |
| `interpret.ts` | `createTurnInterpreter({gateway})` → `interpretTurn(snapshot, turn)`: LLM primary, rules fallback, **deterministic safety floor**; emits `ProblemFingerprint`s. |
| `planner.ts` | `createCentralPlanner({gateway, validator?, confidenceThreshold?})` → `plan(snapshot, trigger, budget)` → `PlanResult`. |
| `budget.ts` | `createBudgetTracker(limits)`; `BudgetExhaustedError {dimension: model_calls \| tool_calls \| cost \| wall_clock}`; `DEFAULT_BUDGET` (4 model calls, 12 lookups, 0.50 USD, 90 s). |
| `exec.ts` / `runs.ts` / `run-store.ts` | Run service: `startRun`, `getRun` (AgentRunView-shaped), `listRuns`, `streamRun` (async iterator, cursor resume), `cancelRun`; `RunStore` port + in-memory impl; in-memory event sink. |
| `copilot.ts` | `runCopilot` (staff copilot turn), `CopilotOutputSchema`, `rulesCopilotAnswer` (degraded, cited). |
| `service.ts` | `createIntelligenceService(deps)` — the module's composed service. |
| `index.ts` | Public interface (everything other modules may import). |
| `errors.ts`, `ids.ts` | `AgentError {FORBIDDEN, NOT_FOUND, CONFLICT, VALIDATION_FAILED}`; `randomIds` / `sequentialIds` (`<prefix>_` + [0-9a-z]). |

### Tests (`apps/api/test/agent/*`, `apps/api/test/llm/*`)
`fixtures.ts` (builds contract-valid Case/Problem/Reservation/Unit/Evidence for each of the 14 situations from the
read-only data pack), `plans.ts` (plan builder, fake gateways), `gateway.test.ts` (12), `assembler.test.ts` (8),
`planner.test.ts` (11), `interpret.test.ts` (9), `scenarios.test.ts` (17, golden `__snapshots__/scenarios.test.ts.snap`),
`runs.test.ts` (6), `copilot.test.ts` (3).

## Public interface (all take `RequestContext` where they touch data)

```ts
const intel = createIntelligenceService({ cases, context, history,       // W3a / W1 ports
  gateway?,            // default createLlmGatewayFromEnv(process.env)
  validator?, actions?, events?, store?, ids?, now?, confidenceThreshold? });

intel.llm                                   // { available, primary, fallback, reason } → "degraded" badge
intel.assembleContext(ctx, { caseId | problemId | reservationId, role: 'agent'|'staff'|'guest', purpose, query? })
  → ContextSnapshot
intel.interpretTurn(snapshot, { turnId, text, language, observedAt }) → InterpretResult
  // problems[] { ref, category, object{kind,label}, room, symptom, status: reported|still_broken|resolved|requested,
  //   since, safetyRisk, vulnerableGuests, quote, fingerprint: ProblemFingerprint (key: null), requiresConfirmation }
  // intents[] { kind, problemRef, text }, language, urgency: low|normal|high|emergency, interpreterId, degraded
intel.plan(snapshot, trigger, budget?) → PlanResult
  // { plan: Plan (contract), plannerId: 'llm:<provider>/<model>' | 'rules@1', degraded, degradedReason, model,
  //   promptTemplateId, report: { claims, unsupportedClaims, dropped[], notes, securityFlag }, attempts, budgetExhausted }
intel.startRun(ctx, { subject, purpose, trigger: { kind, ref, turn?, instruction?, interpretation? },
  role?, budget?, conversationId? }) → { runId, started: AgentRun, done: Promise<RunResult> }
intel.getRun(ctx, runId) → { run: AgentRun, steps: AgentRunStep[], evidence: EvidenceItem[] }  // = AgentRunView
intel.listRuns(ctx, { caseId? }) → AgentRun[]
intel.streamRun(ctx, runId, cursor?) → AsyncIterable<AgentStreamEvent>   // SSE-ready; ids "<runId>:<000001>"
intel.cancelRun(ctx, runId) → AgentRun
intel.postCopilotMessage(ctx, caseId, { conversationId, clientMessageId, text, previous? })
  → { conversationId, turnId, runId, cursor, done }   // = CopilotMessageAccepted + completion
```
Scopes enforced in the service: `agent:run` (start/cancel/copilot), `agent:read` (get/list/stream), copilot = staff
actor only; snapshots without `evidence:read` are capped to the `guest` role. Runs are tenant-isolated.

## How each brief item / blueprint ID is met

| ID | Implementation | Evidence (test) |
|---|---|---|
| A-001 one planner | `createCentralPlanner` used by plan runs, copilot (same assembler + `guardPlan` + catalogue), and callable by jobs/voice/web via `startRun` | `scenarios.test.ts` (voice ctx), `copilot.test.ts` |
| A-002 typed plan | `PlannerOutputSchema` (contract `Plan` + claims) as provider JSON schema; output schema-validated; malformed → `invalid_output` → retry → fallback | `planner.test.ts` "rejects malformed plans by schema…" |
| A-003 rules fallback | `rules@1` on unconfigured / outage / invalid output; `AgentRun.degraded=true`, `degradedReason`, `error` trace step | `planner.test.ts`, `runs.test.ts` "marks a run degraded…", 14 scenarios |
| A-004 one assembler | Snapshot depends only on (subject, effective role, purpose, query, records); `id = ctx_` + sha256(content) | `assembler.test.ts` "voice and staff copilot get the identical snapshot…", `scenarios.test.ts` |
| A-005 provider abstraction | `llm/` gateway; domain code names a task, never a model | `gateway.test.ts` |
| A-006 reasoning ≠ authority | Guard never sets tier/approver; tool `defaultTier` only shown as info; `forbidden` dropped; proposals → `ActionProposalPort` | `planner.test.ts` catalogue test, `runs.test.ts` (port records, nothing executes) |
| A-020 reasons | `humanReason` from planner or guard: `safety`, `security`, `conflicting_evidence`, `low_confidence`, `policy`, `guest_request`, `provider_outage`, `budget_exhausted` | `planner.test.ts` "escalates contradictions, safety and low confidence…" |
| A-022 episodic memory | `HistoryPort.searchResolutions/searchConversations` → `snapshot.history` (staff/agent roles only), citable by `sourceId` | `assembler.test.ts` role scoping |
| A-024 citations | Claims with no snapshot id → `unsupportedClaims`; fabricated ids stripped from intents; side-effecting intent with no valid evidence dropped; confidence capped at 0.6 when anything was unsupported; copilot shows flagged claims | `planner.test.ts` "drops unsupported claims…", `copilot.test.ts` |
| A-025 contradictions | `detectContradictions(facts)`: same key, different values (reservation times/status + `ContextPort.facts`) → guard sets `conflicting_evidence` | `assembler.test.ts`, `planner.test.ts` |
| A-026 budget | model calls / tool lookups (each port lookup counts) / cost (USD micros) / wall clock → `budget_exhausted` plan, `budget` trace step, no proposals | `planner.test.ts` budget suite, `runs.test.ts` "stops on the tool-lookup budget…" |
| SEC-005 secrets | Assembler drops `secret` visibility; `sanitizeText` masks labelled secrets (`WLAN-Passwort: X`, `door code is 4711#`, `key box code: 0815`) + emails/phones/tokens/4–8 digit codes; all model-bound text passes it | `assembler.test.ts` "never puts secrets into model context…" |
| SEC-009 injection | Retrieved records/history with instruction-like text are **quarantined** (model sees title + flag only); guard drops intents citing quarantined evidence or flagged turns, or whose rationale/input reads like an injection; a flagged *guest turn* allows only read-only lookups; any of these ⇒ `humanReason: security`. Zero false positives on 364 data-pack texts | `planner.test.ts` "prompt injection" suite (naive obedient fake model + compromised model), `assembler.test.ts` |
| SEC-010 allowlisted args | Tool must be in `TOOL_CATALOGUE`; inputs: safe keys, depth ≤3, ≤1000-char strings, no URLs (except `web_search.*`), no shell/SQL-looking text, `caseId/problemId/reservationId/unitId/propertyId/buildingId` must be in the snapshot scope; optional `ToolInputValidator` (W3b's real input schemas) | `planner.test.ts` "only allows catalogue tools…" |
| O-002 trace | `AgentRun` (plannerId, model/version, promptTemplateId, contextSnapshotId, budget, usage incl. tokens + cost, outcome) + `AgentRunStep`s: `retrieval` per lookup, `context_assembled` (evidence/source ids, redactions, quarantined, contradictions), `model_call` per attempt (provider, model, template, tokens, latency, cost, error code, fallback), `tool_proposed` (accepted + dropped with reason), `clarification`, `message`, `budget`, `error` | `runs.test.ts` first test |
| V-009 interpretation | `interpretTurn` multi-intent + negation, fingerprint fields | `interpret.test.ts` ("the wifi is back but the oven still smells of gas" → wifi `resolved` (requiresConfirmation) + oven `still_broken` safety, urgency `emergency`; "not back yet" → `still_broken`; dishwasher + oven = 2 problems; de/it) |
| 14 scenarios | Each situation's first guest message through `startRun` → sane, schema-valid plan; golden snapshot of interpretation + tools + humanReason; plus an LLM-mode pass for all 14 | `scenarios.test.ts` |

## Design decisions (and why)

1. **Plan-level guard lives in `apps/api/src/agent/plan-guard.ts`, not in `packages/tickets`.** The tickets
   `guardPlanner`/`validatePlannerOutput` validate the legacy `Proposal[]` against legacy `Case`s; the contract `Plan`
   is a different shape and `packages/tickets` has no dependency on `@arbio-station/contracts`. Adding one is W3a's
   call. So I made **no edit to `packages/tickets/src/agent/{planner,guard}.ts`** and implemented the equivalent
   (`validatePlanOutput` + `guardPlan`) for `Plan`. `rules@1` is a snapshot-native port of the same deterministic
   posture (acknowledge, work order for faults, read-only lookups, escalate the rest); the legacy
   `createRulePlanner` stays wired in `station.ts` until W3 retires it.
2. **The guard escalates, it never authorizes.** It may only *add* a `humanReason` (first wins) and drop intents.
3. **Loose citations in model output, strict contract out.** One fabricated evidence id must not void a whole plan,
   so `PlannerIntentSchema.evidenceIds` is `string[]`; the guard reduces it to real `EvidenceId`s and the final value
   is re-parsed with the contract `PlanSchema`.
4. **Guest turns are data but stay visible** (the model must read the guest); retrieved/persistent records with
   injection-like text are withheld entirely (OWASP: persistent memory / retrieved content).
5. **Safety floor**: if the deterministic interpreter sees gas/fire/smoke/flood and the model does not, the safety
   mention is added and urgency becomes `emergency`; the planner guard escalates `safety`.
6. **Copilot = a run** (`purpose: answer_question`, `trigger.kind: copilot_message`), so it gets the same trace,
   budget, stream, events and guard. Streaming is chunked after generation (`copilot.delta` ×N, then
   `copilot.message`); token-level provider streaming is a later optimisation.
7. **Fallback provider is promoted** when only its key exists (e.g. only `OPENAI_API_KEY`).

## Env (for W-tooling's `.env.example`)
```
# LLM gateway (apps/api/src/llm). Without keys the planner runs visibly degraded on rules@1.
LLM_PROVIDER=gemini            # gemini | openai | none
LLM_FALLBACK_PROVIDER=openai   # openai | gemini | none (default: the other provider if it has a key)
GEMINI_API_KEY=                # or GOOGLE_API_KEY
OPENAI_API_KEY=
# optional model overrides (defaults: gemini-2.5-pro / gemini-2.5-flash, gpt-4.1 / gpt-4.1-mini)
GEMINI_MODEL=
GEMINI_FAST_MODEL=
OPENAI_MODEL=
OPENAI_FAST_MODEL=
```
`env.ts` is not mine; `createLlmGatewayFromEnv` reads `process.env` directly and never throws. If platform wants
these in the zod env schema, add them as optional strings (Request R6).

## Dependencies added (apps/api, exact pins)
- `@google/genai@3.6.1` — already in the lockfile (voice uses it).
- `openai@7.61.0` — published 2026-11-19 (>7 days old), no runtime dependencies (optional peers only).
`pnpm-lock.yaml` changed only by `pnpm --filter @arbio-station/api add --save-exact …`.

## Contract changes
**None.** Candidates for a later additive contract change (I did not want to collide with W0b):
- `ContextSnapshot` and `TurnInterpretation` as components (today internal zod schemas in `agent/snapshot.ts`,
  `agent/interpretation.ts`); W3a's correlation will want `TurnInterpretation` typed in contracts.
- `HistoricalResolutionHit` / `HistoricalConversationHit` have no `evidenceId`, so copilot citations
  (`{evidenceId, sourceId, title}`) can only point at evidence items, not history hits (history is still citable by
  `sourceId` in claims).

## Verification
- `pnpm --filter @arbio-station/api exec vitest run test/agent test/llm` → **7 files, 66 tests passed**.
- `pnpm verify` (root): verify:scripts ✓, build ✓ (all 6 projects), typecheck ✓, lint ✓ (biome, 132 files in api);
  tests: contracts 47/47, tickets 265/265, api-client 5/5, web 125/125, voice 453/453, **api 222/224** — the 2
  failures are `test/review-fixes.test.ts:69` (S07) and `:84` (S02) hitting the 20 s `testTimeout` (22.0 s / 29.7 s)
  on a machine at 100 % CPU (several agents). They also fail when run alone under this load, are the **same two
  tests W-tooling-fix1 reported**, exercise only the legacy station/demo path (no code of mine), and I did not change
  any timeout or assertion. (A tickets test once hit a load timeout inside the pre-commit hook; it passed 265/265
  on re-run.)

## Commit status (please read)
- **Committed:** `f8546be feat(llm): provider-agnostic LLM gateway with Gemini, OpenAI and a deterministic fake`
  (apps/api/src/llm, apps/api/test/llm, apps/api/package.json, pnpm-lock.yaml). Its pre-commit hook was **fully
  green**: api 29 files / 224 tests (includes all 66 of my tests; the agent files were already in the tree),
  tickets 265, contracts 47, api-client 5, web 125, voice 453.
- **Staged but NOT committed:** the whole `apps/api/src/agent/**` and `apps/api/test/agent/**` (29 files, `git
  status` shows them as `A`). The pre-commit hook failed **4 times in a row** only on
  `review-fixes.test.ts` S07 / S02 (20.3–21.7 s vs the 20 s timeout; the machine is at 100 % CPU). The exact same
  code and test set had passed the hook minutes earlier. I did not bypass the hook (`--no-verify`) without explicit
  approval and did not touch the legacy timeouts. To land it:
  `git -C D:\Arbio-Station\.wt\w2-intelligence commit` with the message below, when the box is quieter (or with
  `--no-verify` if the manager approves).

```
feat(agent): one central planner with context assembler, guard, runs and copilot

- assembleContext: role-scoped ContextSnapshot (identical for voice and copilot on the same
  case/role), secrets as placeholders, injection-like records quarantined, evidence ids for
  every citable item, contradiction detection (A-004, A-025, SEC-005, SEC-009).
- plan(): LLM primary with typed Plan JSON output, guardPlan (catalogue + allowlisted,
  in-scope tool inputs, citation validator, escalation reasons), rules@1 fallback that is
  visibly degraded, run budget (A-002, A-003, A-006, A-020, A-024, A-026, SEC-010).
- interpretTurn: multi-intent / negation-aware turn interpretation with problem
  fingerprints, LLM primary + deterministic safety floor (V-009).
- Agent runs: contract AgentRun / AgentRunStep trace, AgentStreamEvent stream with cursor
  resume, run.* domain events, cancel; case copilot as a run with cited answers (O-002, S-008).
- Ports (W1 context/history, W3 cases/tools) with in-memory fakes; tests use FakeProvider only.

Co-Authored-By: Devin W2 (via Arbio orchestrator)
```
- Suggestion for W-tooling: `review-fixes.test.ts` S07/S02 replay the demo through PGlite and sit right at the 20 s
  limit on a loaded box. Give those two tests an explicit per-test timeout (e.g. 60 s), or move them to a slow
  suite, so the hook stops blocking unrelated commits. That file isn't mine, so I didn't change it.

## Requests for other owners
- **R1 (W1 context/history):** implement `ContextPort` (`stay`, `rankEvidence`, optional `facts`) and `HistoryPort`
  from `apps/api/src/agent/ports.ts`, visibility-filtered for `ctx` *before* returning; never return `secret` items.
  **Accepted turns must be retrievable as `EvidenceItem` (`sourceType: message`)** — the guard requires ≥1 real
  evidence id for every side-effecting intent, so a plan on a brand-new turn can only cite it if it is evidence.
  `facts()` should emit normalized keys (`checkin_time`, `checkout_time`, `booking_status`, `vendor_eta`, …) for A-025.
- **R2 (W1 storage):** Postgres `RunStore` (tables for runs / steps / frames; `subscribe` via LISTEN/NOTIFY or poll)
  and a `RunEventSink` on the event store for `run.started/completed/failed` (I build schema-valid events,
  `streamId = runId`, seq per run).
- **R3 (W3a cases):** implement `CaseReadPort.loadCase(ctx, {caseId}|{problemId})` → `{case, problems, actions,
  incident, recentTurns}` (contract types). Correlation can consume `interpretTurn(...).problems[].fingerprint`
  (key left `null` for you to compute) and must treat `status: resolved` as a claim (`requiresConfirmation`).
- **R4 (W3b tools/policy):** implement `ActionProposalPort.propose(ctx, {caseId, problemId, runId, intent})` →
  `{actionId}` (policy evaluates afterwards), and `ToolInputValidator.validate(toolId, input)` against each
  `ToolDef.inputSchema` (SEC-010; the guard already enforces a structural allowlist without it).
- **R5 (route wiring, after the Express port):** `agent/routes.ts` handlers map 1:1 to `startRun` (body
  `StartAgentRunRequest` → `trigger: {kind: 'staff_instruction', instruction}`), `listRuns`, `getRun`,
  `streamRun` (SSE, `Last-Event-ID` = cursor), `cancelRun`, `postCopilotMessage` (needs W4 `conversations` to
  find/create the staff member's `staff_copilot` conversation and persist the staff turn first),
  `listCopilotMessages` (W4), copilot events = `streamRun(runId)` filtered per case. `AgentError.code` maps to
  problem+json (FORBIDDEN 403, NOT_FOUND 404, CONFLICT 409, VALIDATION_FAILED 422).
- **R6 (platform/W-tooling):** env vars above in `.env.example` (and optionally `env.ts` as optional strings).
- **R7 (W4 voice / W3 jobs):** the `planner_run` job / accepted-turn handler should call
  `startRun({subject, trigger: {kind:'turn_accepted', ref: turnId, turn: {turnId, text, language, observedAt}}})`;
  voice renders `plan.guestReply` only via the conversation stream, never directly.

## Known gaps / honest limitations
- **Not wired to HTTP or to real ports yet** (by design of P1 rules): no route, no Postgres run store, no real
  W1/W3 ports. Everything runs against fakes in tests.
- **No real provider call was made** (per rules). Gemini/OpenAI adapters are tested against injected SDK-shaped
  clients; request shapes follow the SDK typings in `node_modules` (`responseJsonSchema`, `json_schema`
  response_format) but a live smoke test with real keys is still needed. Gemini's JSON-schema subset may reject some
  zod-generated constructs (e.g. id `pattern`s); if so, a schema simplifier is needed in `structured.ts`.
- **Prices are estimates** (`PRICE_USD_PER_MTOK`); unknown models give `cost: null` and the cost budget then only
  counts priced calls.
- **Free-text person names are not redacted** in model context (e.g. "Henrik", "Anna" in problem summaries from the
  data pack). Secrets/contacts/codes are; names need upstream redaction (W3a `redactForEvent`-style on problem facts,
  or a name list from the reservation passed to the assembler). Not solved here.
- The rules interpreter is lexicon-based (en/de/it/fr); it is a fallback and safety floor, not the primary
  intelligence. Known misses are acceptable degradations (e.g. "We would like to shower" is not a problem).
- `streamRun` waits for the terminal frame; with the in-memory store a crashed process leaves a stream waiting
  (the Postgres store should time out / mark runs failed on lease expiry).
- Copilot streaming is chunked after generation, not token streaming.
- `rules@1` hands most requests/questions to a human with `provider_outage` (it cannot read knowledge) — intended:
  degraded mode must not guess.
