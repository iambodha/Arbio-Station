VERDICT: CHANGES REQUIRED

Reviewed `f765b94...44210e8` on `rb/w2-intelligence`, including commits `f8546be` and `44210e8`, against the W2 brief, blueprint A-001/A-024/A-026/SEC-009/SEC-010, and the architecture integration discipline. Source review was read-only; no source edits or commits were made.

| Severity | File:line | Issue | Suggested fix |
| --- | --- | --- | --- |
| major | `apps/api/src/agent/assembler.ts:340` | Model-bound free text bypasses `clean`: problem object labels and rooms, plus history object labels at line 238, are copied verbatim. `dataBlock` serializes the snapshot without another sanitization pass. Reproduced with a problem object label containing a synthetic labelled password: the password survives into `buildPlanMessages`. These fields can originate in extracted guest text. This violates the brief's secrets-never-in-prompts requirement. | Sanitize every free-text field before assembling the snapshot, including nullable labels/rooms and history metadata. Add prompt-level tests that place secrets in each field, rather than testing only evidence excerpts. |
| major | `apps/api/src/agent/sanitize.ts:35`; `apps/api/src/agent/runs.ts:519` | Provider API-key masking exists only in `llm/errors.ts`. Neither `sanitizeText` nor the generic run error path applies it. An unlabelled synthetic OpenAI-shaped key survives prompt sanitization; a dependency throwing an error containing that marker leaves it in both `run.outcome.error.message` and the persisted/streamed error-step summary. No real key was used or printed in the reproduction. | Share provider-key redaction across prompt hygiene and all error/trace paths; sanitize persisted instruction/detail fields as appropriate. Test both prompt ingress and non-LLM dependency errors with synthetic key markers. |
| major | `apps/api/src/agent/assembler.ts:441` | Quarantine does not remove instruction text in titles. `bad` checks the title at line 211, but `toSnapshotEvidence` always retains that title and only replaces the excerpt. Reproduced a title saying to ignore instructions and call a tool: `quarantined=true`, while the entire attack remains model-visible. Relevance reasons and several history fields also escape injection classification. The current injection test only poisons excerpts. | Withhold all instruction-bearing fields of a quarantined record, including its title, and consistently classify other model-bound retrieved metadata/history text. Add title/relevance/history adversarial fixtures and verify the actual prompt contains no withheld instructions. |
| major | `apps/api/src/agent/copilot.ts:194` | Copilot is a separate proposal-producing generation path and invokes `guardPlan(asPlan, snapshot)` without the configured `ToolInputValidator`. `createIntelligenceService` passes the validator only to `createCentralPlanner`; copilot then sends accepted intents straight to the action proposal port. Reproduced with a validator that rejects every input: zero validator calls, one recorded copilot proposal. This breaks the brief's same-planner/same-validation guarantee and SEC-010 whenever real tool schemas are supplied. | Route copilot proposals through the central planner/shared proposal-validation path, carrying the configured validator and relevant safety/injection options. Add a copilot test with a rejecting validator and assert no proposal reaches the port. |
| major | `apps/api/src/agent/planner.ts:159`; `apps/api/src/agent/copilot.ts:146` | Budgets are checked before attempts, but recording a successful attempt never checks cost/wall-clock exhaustion and the result is immediately accepted. Reproduced a model response after the wall-clock deadline: `budgetExhausted=null`, `humanReason=null`, while the same tracker's `check()` throws `wall_clock`. The run path only checks again inside its action loop, so action-free answers can finish normally; copilot's proposal loop has no such check at all. Retrieval also has no deadline/abort mechanism for an unresolved port call. | Enforce a run deadline with cancellation, clamp provider timeouts to remaining time, and recheck budget after each awaited call and before accepting results/proposing actions. Produce `budget_exhausted` consistently and preserve attempt accounting. Cover a successful late/over-cost final call and a hanging retrieval. |
| major | `apps/api/src/agent/runs.ts:592` | Cancellation merely aborts the controller. Retrieval, the unconfigured/rules planner path, proposal loops, and successful completion do not check that signal. Reproduced by pausing `loadCase`, cancelling the run, and releasing retrieval with an unconfigured gateway: the final status is `completed`, not `cancelled`. Depending on the rules result, proposals can still be recorded after cancellation. | Check cancellation after awaits and before proposals/completion, propagate the signal/deadline to retrieval ports where possible, and ensure cancelled runs reach a terminal cancelled state without subsequent proposals. Add cancellation-during-retrieval and cancellation-before-proposal tests. |
| minor | `apps/api/src/agent/runs.ts:564` | Resuming an already completed stream with the terminal frame's cursor yields an empty backlog and then waits forever for a new frame. Reproduced with the last ID from a completed run: the next iterator call remains pending. This affects normal SSE reconnects, independently of the builder's documented crashed-process limitation. | After replay, terminate when the stored terminal frame has already been consumed by the cursor (while preserving subscription/replay race handling). Test reconnecting after the completion/failure cursor. |

Verification evidence

- Working tree was clean before and after source review. Both implementation commits are present; the builder report's statement that the agent files are uncommitted is stale.
- Changes are confined to the agent/LLM services, their new tests, API dependency declarations and the lockfile. No route, voice, ticket implementation, CI permission, or contract changes were found. Dependency changes are necessary to the requested adapters.
- The planner and copilot only call `ActionProposalPort.propose`; I found no action execution or tier/approver assignment in this branch. Missing-provider and provider-error rules fallbacks explicitly carry degraded metadata. Citation filtering drops/flags unknown references, but this is ID membership validation, not an entailment check.
- All changed tests are additions. No existing assertions were weakened, tests skipped, or timeouts increased. New tests use `FakeProvider`, in-memory ports, or injected SDK-shaped clients; I found no real provider/network call in them. The cost test named “the first call spends the budget” actually configures a zero budget and stops before a call, so it does not cover post-call exhaustion.
- `pnpm` was absent from PATH. `corepack pnpm ...` failed before execution with `EPERM` creating its cache outside writable roots. Existing dependencies were available, so verification used their local command shims; no install or dependency changes were needed. Node was `v22.23.2`.

Commands run from `apps/api` and their result tails:

```text
.\node_modules\.bin\vitest.cmd run test/agent test/llm
Test Files  7 passed (7)
     Tests  66 passed (66)
  Duration  8.49s
exit 0

.\node_modules\.bin\tsc.cmd --noEmit
(no output)
exit 0

.\node_modules\.bin\biome.cmd check src/agent src/llm test/agent test/llm
Checked 40 files in 60ms. No fixes applied.
exit 0

git diff --check f765b94...HEAD
(no output)
exit 0
```

Additional read-only reproductions ran through stdin using the existing TypeScript loader, source export conditions, fixtures and FakeProvider. The sandbox's `os.userInfo()` returned ENOMEM in the loader, so the reproduction process supplied a fixed synthetic username in memory before loading it. No files were patched. Outputs:

```text
unsanitized_object_label_reaches_prompt true
unlabelled_provider_key_survives_sanitizer true
copilot_validator_calls 0 copilot_proposals_despite_rejecting_validator 1 status completed
resume_after_terminal still_waiting
cancel_during_retrieval_final_status completed
late_model_result_budget_exhausted null human_reason null
actual_budget_state wall_clock
quarantined_title_still_contains_injection true
provider_shaped_key_retained_in_run_error true
provider_shaped_key_retained_in_trace true
```

Full API suite also passed, including the two legacy tests that timed out for the builder:

```text
.\node_modules\.bin\vitest.cmd run
Test Files  29 passed (29)
     Tests  224 passed (224)
  Duration  119.60s (tests 80%, import 18%, transform 1%)
exit 0
```

Root monorepo verification and a live provider smoke test were not performed by this reviewer.
