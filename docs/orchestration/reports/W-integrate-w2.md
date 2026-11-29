# W-integrate-w2: intelligence layer merged onto main, all green

Branch `rb/integrate-w2` (worktree `D:\Arbio-Station\.wt\integrate-w2`), based on `main` @ `43e012a`. **Not pushed.**

## Commits
| sha | what |
|---|---|
| `1f3f251` | `merge: intelligence layer (rb/w2-intelligence) onto main` (`--no-ff`, all 6 W2 + W2-fix1 commits up to `903c57f`) |
| `64257ac` | `fix(agent): stamp run events and stream frames with the final contract envelope` |

The pre-commit hook (`pnpm check`) ran on both commits and passed. It checks the working tree, though, and the fix was
already there when the merge commit ran. **`1f3f251` by itself does not typecheck**, because the envelope fix is in the
next commit. Only take the branch tip, never the merge commit alone.

## 1. Merge
- Conflicts: only `apps/api/package.json` and `pnpm-lock.yaml`. Everything under `src/llm/**`, `src/agent/**`, the tests and
  the `src/logging/redact.ts` change (provider-key/labelled-key masking from W2-fix1) merged cleanly.
- `apps/api/package.json`: kept `express` and `helmet` from main, added `@google/genai@3.6.1` and `openai@7.61.0`, and dropped
  `@hono/node-server`. W2 only had it because it branched from the Hono-era shell; nothing under `apps/api` imports hono.
- W2 has no `routes.ts`, so I didn't touch any routes, `packages/tickets/**`, cases/correlation/verification/policy/station, or
  migrations.
- I didn't change any ports or fakes (`src/agent/ports.ts`, `src/agent/fakes.ts`, `test/agent/fixtures.ts`).

## 2. Adapting to the final contracts (W0b / W0-fix1)
Only these two files changed: `apps/api/src/agent/exec.ts` and `apps/api/src/agent/runs.ts`.
- **Events need `eventId/resource/action`:** `runEvent()` in `runs.ts` now builds `run.started`, `run.completed` and `run.failed` with
  `...eventEnvelope(ids('evt'), 'run.<x>')` from `@arbio-station/contracts`. Before this, the domain events failed
  `Run*EventSchema.parse`.
- **Literal stream types (`AgentStreamEvent`):** `FrameDraft` in `exec.ts` now leaves out `id | eventId | resource | action | occurredAt`.
  `appendFrame()` in `runs.ts` adds them with `eventEnvelope(`${runId}:NNNNNN`, f.type)`. The places that emit frames
  (`copilot.ts` `copilot.delta`/`copilot.message`, `exec.ts` `action.proposed`, `runs.ts` `run.*`) still pass only
  `{ type, data }`, and the distributive `Omit` keeps `type` checked against the literals. `AgentStreamEventSchema.parse` runs on every frame.
  This fixed the 7 `tsc` errors that came up right after the merge.
- **`{data, meta}` pages:** nothing to change. W2 code neither returns nor reads a `Page<T>`: the ports return arrays/records, and
  there are no list endpoints because W2 has no routes. A grep for `Page|nextCursor|items:` in `src/agent`, `src/llm` and the tests
  finds nothing.
- **ExecutionProof (successful receipts only):** nothing to change. W2 never creates or reads `action.proof` or receipts, and the test
  fixtures build no `Action` objects. The copilot only filters on `action.state`.

## 3. Lockfile
- After `pnpm install` the lockfile diff vs main is +39 lines (`openai@7.61.0` plus the importer entries). `@google/genai` was
  already locked through voice, and `@hono/node-server` isn't added.
- `pnpm install --frozen-lockfile --offline` → `Done` (it works).
- pnpm warns that it ignored the `protobufjs@7.6.6` build script (approve-builds). That was already true before; I didn't change anything.

## 4. Verification
`pnpm verify` → exit 0 (verify:scripts, build, typecheck, lint, test):
```
packages/tickets     Test Files 37 passed   Tests 265 passed
packages/api-client  Test Files  1 passed   Tests   5 passed
packages/contracts   Test Files  6 passed   Tests  60 passed
apps/web             Test Files 31 passed   Tests 174 passed
apps/voice           Test Files 47 passed   Tests 453 passed
apps/api             Test Files 31 passed   Tests 274 passed
apps/api lint: Checked 146 files ... No fixes applied.
```
W2 suites only (`vitest run test/agent test/llm`): **8 files, 89 tests passed** (23 regression tests + 66 W2 tests).
`test/agent/review.test.ts` alone: **23/23 passed**. The scenario snapshots (`__snapshots__/scenarios.test.ts.snap`) didn't change.

## Notes / follow-ups
- Run-stream frame ids look like `${runId}:000001`, unchanged from W2. They parse as a `StreamCursor` today.
- Wiring to real services is still open, as the brief says: the W1 context/history/event-store, W3a cases and W3b tools ports are
  still served by the fakes in `src/agent/fakes.ts`, and there's no agent `routes.ts` yet.
- Local Node is 22.23 and contracts want 24.x. That's only an engine warning; nothing failed because of it.
