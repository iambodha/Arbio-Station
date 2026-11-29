# W2-fix1: fixes for the W2 review (R-W2-intelligence.md)

Branch `rb/w2-intelligence` (worktree `D:\Arbio-Station\.wt\w2-intelligence`). Four commits on top of `44210e8`, not pushed:

| Commit | Rows |
| --- | --- |
| `c519585` fix(agent): one shared redactor masks provider keys in prompts, LLM errors and run traces | 2 |
| `68141aa` fix(agent): sanitize every model-bound field and withhold whole quarantined records | 1, 3 |
| `f99004e` fix(agent): one guard + proposal path for copilot, post-call budgets, real cancellation | 4, 5, 6 |
| `903c57f` fix(agent): resuming a finished run stream returns instead of hanging | 7 |

Rows 1 and 3 are in one commit because both change the same assembler lines. Rows 4–6 are in one commit because they share the new abort plumbing (`abort.ts`) and the single proposal path (`exec.proposeIntents`). Every commit went through the pre-commit hook (`pnpm check`: typecheck + Biome + all workspace tests), and the hook passed each time.

The reviewer's reproductions are now regression tests in `apps/api/test/agent/review.test.ts`, one `describe` per row, 23 tests in total. **I confirmed each new test fails on the source it fixes** by stashing `src/` and re-running: rows 2, 1/3 and 4–7 went 2/2, 5/5 and 15/15 failing (×) before the fix, and all pass after it.

## Row by row

### 1 (major): model-bound free text bypassed `clean` (`assembler.ts:340`, `:238`)
**Fixed.**
- **Assembler:** `createContextAssembler` now has one boundary, `clean()`, plus `cleanN()` for nullable fields. These fields now go through it:
  - problem `objectLabel` and `room`
  - history `objectLabel` and `resolutionId`
  - fact `key` and `value`
  - `incident.system`
  - the booking `channel`
- **Final pass over the data block:** `prompts.ts dataBlock()` now runs `sanitizeDeep()` (new, in `sanitize.ts`) over the whole data object before serializing it. This covers the snapshot plus extras such as `triggerTurn`, `staffInstruction`, `staffQuestion` and `previousCopilotTurns`. Every string leaf goes through `sanitizeText`.
- **Why the pass runs on the object, not the JSON string:** running the label masker over serialized JSON can swallow a closing quote (`PIN - [secret]"}` would be matched) and break the block.
- **Ids are kept as-is:** values shaped like ids under id keys (`id`, `*Id`, `*Ids`) are left verbatim. The code redactor would otherwise turn `rsv-12345678` into `rsv-[CODE]`, and the model must cite ids exactly.
- Tests:
  - `review #1 › secrets in problem labels/rooms, history labels, titles and facts never reach a prompt` is the reviewer's case. It puts labelled secrets in the problem label, room and title, the evidence relevance reason, the history label, attempted actions and a fact value, plus a synthetic `sk-` key in an evidence title. It then checks the plan, interpret and copilot prompts and the snapshot.
  - `› the final dataBlock pass sanitizes a field the assembler missed, and keeps ids verbatim` checks the case, unit, reservation and snapshot ids.

### 2 (major): provider-key masking only in `llm/errors.ts` (`sanitize.ts:35`, `runs.ts:519`)
**Fixed.**
- **One shared redactor:** `logging/redact.ts redactString` now masks:
  - `sk-…` (OpenAI/Anthropic), `AIza…` (Google), `gh[pousr]_…` and `AKIA…` shapes;
  - values after labels such as `api_key=`, `GEMINI_API_KEY=`, `"apiKey": "…"`, `access_token`, `client_secret`;
  - bearer, basic and JWT tokens (as before).
- **Who uses it:** `llm/errors.ts` (its local `PROVIDER_KEY` is removed), `agent/sanitize.ts` (`sanitizeText`, so prompt ingress) and the run service.
- **Run service changes:**
  - error message and error step summary (already passed through `redactString`, which now masks keys);
  - every step `detail` goes through the new `redactTrace`;
  - `degradedReason` is redacted on start and on every `patch`;
  - `run.instruction` is sanitized with `sanitizeText` before it is persisted or streamed.
- Tests:
  - `review #2 › the shared redactor masks …`
  - `› a non-LLM dependency error carrying a key never reaches run.outcome.error or the trace`. Here `rankEvidence` throws with a synthetic `sk-` key plus a bearer token, and the instruction carries an `AIza` marker. The test checks the run, steps, stream frames and `getRun` view.
- All markers are synthetic and built at runtime. No real key was used.
- **Note for integration:** `logging/redact.ts` is a shared (non-W2) file. The change only adds masking, so logs gain provider-key redaction too. `test/logger.test.ts` is unchanged and passes.

### 3 (major): quarantine kept the title (`assembler.ts:441`)
**Fixed.**
- **Detection:** instruction-like text in any model-bound field of a retrieved record now quarantines the whole record. The fields checked are:
  - evidence: title, excerpt, relevance reason
  - resolution history: summary, label, symptom, relevance reason, attempted actions
  - conversation history: excerpt, summary, relevance reason
  - facts: key, value
- **What a quarantined record keeps:** only its ids and flags.
  - Evidence title becomes `QUARANTINED_TITLE` and its relevance reason becomes `QUARANTINED_TEXT`.
  - History label and symptom become `null`, attempted actions `[]`, relevance reason withheld.
  - Fact key and value become `[withheld]`.
- **Citations:** quarantined records are no longer citable by claims (`snapshot.ts citableIds`). Their text was never shown, so nothing the model says can rest on them.
- Tests:
  - `review #3 › an injected title / relevance reason is withheld …` (the reviewer's title attack)
  - `› injected history labels, attempted actions, relevance and fact values are withheld`
  - `› a naive model that obeys any instruction in its prompt finds none to obey` (end-to-end through `createCentralPlanner`, checking the real prompt)
  - `› a claim cannot rest on a quarantined record`
- **One existing test changed:** in `test/agent/assembler.test.ts`, the quarantine test used to find the record by its title, which is now withheld. It now looks it up by `evidenceId` and also asserts that the title is withheld. No assertion was weakened.

### 4 (major): copilot ran `guardPlan` without the validator (`copilot.ts:194`)
**Fixed.**
- **One validation path:** `CentralPlanner` gains `guard(snapshot, raw, context?)`, which runs `guardPlan` with the planner's configured `ToolInputValidator` and confidence threshold. `plan()` uses it for both LLM and rules output.
- **Copilot uses it:** `runCopilot` now takes `planner` (wired in `runs.ts` from `deps.planner`) and calls `req.planner.guard(...)`.
- **One proposal path:** planner runs and copilot runs both send guarded intents through the new `exec.proposeIntents()`, and dropped intents through `exec.recordDropped()`. The duplicated proposal loops are gone.
- Tests:
  - `review #4 › a validator that rejects every input is called and no copilot proposal reaches the port`. The validator is called once (before: 0 calls) and 0 proposals are recorded (before: 1). The trace shows `input rejected by tool schema`.
  - `› the same validator accepting lets the proposal through`

### 5 (major): budgets not checked after successful attempts (`planner.ts:159`, `copilot.ts:146`)
**Fixed.**
- **Tracker:** `BudgetTracker` gains `exceeded()` (non-throwing), `check()` and `remainingMs()`.
  - Cost counts as over budget only when spend is above the limit.
  - `beforeModelCall` still refuses a further call once spend has reached the limit.
- **Check after every call:** the planner, interpreter and copilot run `throwIfAborted(signal)` and `budget.check()` after every model call, including successful ones. A late or over-cost result becomes a `budget_exhausted` result and is not accepted:
  - planner: the existing `exhausted()` plan;
  - interpreter: a rules interpretation with `degradedReason: budget_exhausted: …`;
  - copilot: a "budget reached" answer with no proposals.
- **Attempt accounting is kept:** attempts are collected through `afterAttempt`, so they stay in the trace even when the budget stops the run. Before, `exhausted(e.dimension, [])` dropped them.
- **Hard deadline:** `runs.ts` starts a timer that aborts the run signal with `BudgetExhaustedError('wall_clock')`. It is cleared in `finish`, and `unref`'d.
- **Provider timeouts clamped:** `GenerateCall.remainingMs` caps each attempt's timeout at the remaining deadline. When a clamped attempt times out, the gateway throws `LlmGatewayError('deadline')` instead of retrying, and `abortCause` maps that to `wall_clock`. This removes a race between the clamp and the deadline timer.
- **Proposal loop:** `proposeIntents` re-checks the signal and budget before each proposal, for both planner and copilot runs.
- **Hanging retrieval:** handled by the signal racing in row 6.
- Tests:
  - `review #5 › a model result that lands after the wall-clock deadline is not accepted` (reviewer's case: was `budgetExhausted=null`, now `wall_clock`, with the attempt kept)
  - `› a successful call that pushes spend over the cost limit is not accepted` (provider reports 50,000 µUSD against a 10,000 µUSD limit)
  - `› a late interpretation is not accepted either`
  - `› provider timeouts are clamped to the remaining deadline`
  - `› a hanging retrieval port is cut off by the run deadline` (budget_exhausted wall_clock, and the port's signal is aborted)
  - `› a model that never answers ends the run at the deadline as budget_exhausted`
  - `› a copilot model that never answers stops at the deadline and proposes nothing`
- The misleading existing test name in `planner.test.ts` (it configured a zero budget) is renamed to say exactly that and points to the real post-call tests.

### 6 (major): cancellation only aborted the controller (`runs.ts:592`)
**Fixed.**
- **Abort plumbing:** the new `agent/abort.ts` provides `RunCancelledError`, `abortReason`, `abortCause`, `throwIfAborted`, `throwIfCancelled` and `raceAbort`.
- **Cancel reason:** `cancelRun` aborts with `RunCancelledError`.
- **Retrieval:**
  - Read ports take an optional `opts?: PortCallOptions` (`{ signal }`). This is backward compatible for W1/W3 implementers, and the fakes ignore it.
  - The assembler passes the signal to every port call and races each lookup against it with `raceAbort`. A paused or hung port can no longer hold a cancelled run.
- **Checkpoints:** the run checks for cancellation after assembly, after interpretation, after the planner (which covers the synchronous rules path), before every proposal, after proposals, and right before `finish('completed')`.
- **Outcome:** the catch block maps the abort cause, so a cancelled run ends `cancelled`, never `completed`, and makes no further proposals.
- **Proposals already made are kept:** each proposal is reported through `env.onProposed`, so anything the port recorded before the cancel stays in `run.outcome.proposedActionIds`.
- Tests:
  - `review #6 › cancel while retrieval is paused → cancelled (not completed), no proposals` (reviewer's repro: `loadCase` paused, unconfigured gateway, cancel, then release; was `completed`, now `cancelled`; the port signal is aborted; no `action.proposed` frame)
  - `› cancel while retrieval never returns still ends the run promptly`
  - `› cancel between two proposals: the second is never proposed …`
  - `› copilot: cancel between two proposals stops further proposals and the answer`

### 7 (minor): resuming a completed stream at the terminal cursor hung (`runs.ts:564`)
**Fixed.**
- After replay, `streamRun` now returns when the stored backlog already contains a terminal frame (`run.completed` / `run.failed`).
- It still subscribes before reading the backlog and de-duplicates, so the replay/live race handling is unchanged.
- Tests: `review #7 › cursor = the terminal frame of a completed run …` and `… of a failed run …`. Each resolves to `[]` within 1 s (before: still waiting). An earlier cursor still replays up to and including the terminal frame.

### Other review notes
- The stale "uncommitted" statement belonged to the original builder report; nothing to fix in code.
- The misleading cost test is handled under row 5.
- No other rows were in the table.

## Verification

```text
pnpm verify   (root; exit 0)
  build / typecheck / lint: all workspaces Done (apps/api: biome "Checked 134 files … No fixes applied")
  packages/tickets   Tests 265 passed
  packages/api-client Tests 5 passed
  packages/contracts Tests 47 passed
  apps/web           Tests 125 passed
  apps/voice         Tests 453 passed
  apps/api           Test Files 30 passed (30)   Tests 247 passed (247)

apps/api: vitest run test/agent/review.test.ts  →  Tests 23 passed (23)
```

Test-first evidence: with `git stash push -- src/`, the new tests were all × on the old source (2/2 for row 2, 5/5 for rows 1/3, 15/15 for rows 4–7), then ✓ once the source was restored.

**Flake seen once:** one hook run of `f99004e` failed on the two legacy `test/review-fixes.test.ts` demo-path tests (S07, S02). They timed out at 20 s under full parallel load, and the suite took 234 s that time. This is the same pair the original builder reported. These tests do not import agent or llm code. In isolation they pass (10/10, 46.6 s), and the immediate re-run of the hook was fully green (api 245/245). I did not change their timeouts.

## Interface changes the manager should know about
- `CentralPlanner` now requires `guard()`. There are no other implementations in the repo.
- `runCopilot`'s `CopilotRequest` requires `planner`.
- `ExecEnv` requires `onProposed`.
- `BudgetTracker` adds `exceeded()` and `remainingMs()`. `check()` cost semantics changed from "≥ limit" to "over the limit"; `beforeModelCall` still stops at the limit.
- `LlmGatewayError.code` gains `'deadline'`. Typecheck is clean across all workspaces.
- `GenerateCall` gains optional `remainingMs`.
- Ports gain an optional third parameter, `PortCallOptions { signal? }`, on `loadCase`, `stay`, `rankEvidence`, `facts`, `searchResolutions` and `searchConversations`.
- New exports from `agent/index.ts`: `RunCancelledError`, `GuardContext`.
- Behaviour change: in a run's persisted evidence (`toEvidenceItems`) and in copilot citations, a quarantined evidence item now has a placeholder title.

## Known limits (not hidden)
- A port that ignores the signal keeps doing its own work in the background. The run no longer waits for it.
- An in-flight `actions.propose` call is not raced, on purpose: racing it could orphan an action the port did record. Cancellation stops the run before the next proposal, and the in-flight one is kept on the outcome.
- A cancel that arrives after `finish('completed')` has started (a sub-millisecond window) leaves the run `completed`.
- Guest turns and case/problem titles are sanitized, and turns are flagged, but they are not quarantined. This is unchanged design: they are operational state or the guest's own words, and the guard drops side-effecting intents that cite a flagged turn.
- A copilot run stopped by its budget ends `completed` with a "budget reached" answer. It has no `humanReason`, because copilot runs carry no plan.
- No live-provider smoke test was run; all tests use `FakeProvider` or injected providers.
