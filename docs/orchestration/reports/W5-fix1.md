# W5-fix1 ? review corrections completed

Worktree: `D:\Arbio-Station\.wt\w5-wire`, branch `rb/w5-wire`. Edited only: no commit, push, branch switch, or edits in other worktrees. Existing W5 changes and staged entries were preserved. Read `reports/R-W5-wire.md` and the relevant S-004?S-013 blueprint requirements.

## Every review row

1. **CorrectStation target identity:** `apps/web/src/staff/case-workspace/copilot/correctionTargets.ts` builds an explicit selector from displayed records. `CorrectStation.tsx` requires selection, sends its canonical `{kind,id}`, and includes known `runId` / `originalRecommendation`. Recommendations target the actual approval; evidence targets the evidence link; facts/responses target the actual message; draft replies target their message or producing run; plan steps target the explicitly identified producing run; only the selected brief targets `case_brief` with the case ID. `CopilotPanel.tsx` receives these choices from `WorkspaceView`. `api/map.ts::mapFeedbackRequest` preserves the context fields. `api/client.ts` retains producing-run identity for streamed final messages and run-based drafts. No substitute current-run ID is inferred.
   - Plans/steps have no IDs in the contract. Added optional `CaseWorkspace.planRunId` to identify the actual producing run. Plan correction choices are omitted when it is absent. Existing backend payloads remain valid.
   - `CorrectStation.test.tsx`: six mounted UI ? real API-client ? mocked-fetch request-shape tests cover recommendation, evidence, fact, plan step, draft reply, and brief identities/context; another verifies explicit selection and missing-plan-provenance behavior.
2. **SSE error classes:** `api/sse.ts::stream` parses Problems via `Http.check`, clears the cursor only for contract `type: cursor_invalid` at its documented 400 status, and otherwise preserves it. Other 4xx except 408/429 are terminal and reach subscriber `onProblem`; 501 remains explicitly terminal for an unimplemented endpoint. Network errors, 408/429, and transient 5xx (including gateway 502) retry with exponentially increasing delays capped at 30 seconds. Locally detected malformed stream/protocol failures remain terminal. SSE success status is also checked against the operation definition.
   - `sse.test.ts`: terminal 400/401/403/404/409/410/422/501 callback tests; cursor recovery test uses the complete valid contract Problem; retry tests cover network, 408/429/500/502/503/504, exact increasing delays and repeated 30-second cap, and cursor preservation. Existing malformed-frame/replay/heartbeat/refcount tests pass.
3. **Mounted useWorkspace regression tests:** added `case-workspace/useWorkspace.test.tsx` with `renderHook`. Covers unresolved A fetch, late A mutation failure and copilot stream after A?B; subscription disposal and stale A callback; pending/streaming/asking resets; unchanged decision/copilot retry reusing the key; changed payload using a new key; unmount aborting the copilot signal and unsubscribing. Added an `alive` check to the subscription callback in `useWorkspace.ts` so a disposed A callback cannot refresh B.
   - Added web dev dependencies `@testing-library/react` and `jsdom` plus generated lockfile changes. Only the new mounted tests opt into jsdom; existing tests retain their environment.
4. **Take-over permission:** additive optional `ApprovalCard.canTakeOver` in contracts, mapped to the UI card with false as default. `CaseWorkspace.tsx` uses this explicit permission in API mode rather than inferring it from `reject`. Mock mode retains its existing explicit allowed case operation. Three `CaseWorkspace.test.tsx` cases prove absent/false hide the approval control and true shows it, despite rejection being permitted in all three.
5. **Body parsing aborts:** `api/http.ts::request` rechecks the combined abort signal after error-body parsing, before success handling, and in the JSON/schema catch. Aborts remain AbortError rather than becoming protocol Problems. `http.test.ts` covers cancellation during both successful and error response parsing.
6. **Documented success status:** `Http.request` requires `operation(id).success.status` before accepting/parsing the success payload. Tests reject 201/202/204 for a 200 read and 200/201 for a 202 accepted copilot request. Existing 201 feedback creation and 202 copilot stream tests pass; acceptance still leads to following the actual run rather than implying completion.
7. **Operations channel semantics:** `packages/contracts/src/projections/staff.ts` documents `OperationsRow.channel` as the primary conversation channel, defining primary as the first ID in `case.conversationIds`, null without a linked conversation. It is not the most recent linked conversation.

## Verification evidence

All final verification completed successfully in this worktree using Node v22.23.2 and Corepack pnpm 10.30.3:

```text
corepack pnpm --filter @arbio-station/web typecheck
> tsc --noEmit
EXIT 0

corepack pnpm --filter @arbio-station/web test
Test Files  37 passed (37)
     Tests  245 passed (245)
EXIT 0

corepack pnpm --filter @arbio-station/web build
vite v8.4.0
2602 modules transformed
index-BR1K-_bX.js  1,171.03 kB | gzip: 315.24 kB
built in 1.39s
EXIT 0

corepack pnpm --filter @arbio-station/contracts check
> tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.browser.json
> biome check .
Checked 43 files. No fixes applied.
Test Files  6 passed (6)
     Tests  60 passed (60)
EXIT 0

git diff --check
EXIT 0
```

`docs/api/openapi.yaml` was regenerated and the contracts OpenAPI drift test passes. The normal `gen:openapi` invocation failed in this Windows sandbox because tsx calls `os.userInfo()` to choose its temporary directory and that call returned `uv_os_get_passwd ENOMEM`. Ran the identical generator successfully from `packages/contracts` using a process-local temporary-directory naming fallback (no source/dependency patch):

```text
node --import "data:text/javascript,process.geteuid=()=>0" --import tsx scripts/gen-openapi.ts
wrote D:\Arbio-Station\.wt\w5-wire\docs\api\openapi.yaml
EXIT 0
```

The contracts check script invokes `pnpm` internally, which was absent from PATH despite Corepack being available. A temporary `pnpm.cmd` wrapper in `%TEMP%/arbio-w5-pnpm-shim` delegates to `corepack pnpm`; that directory was prepended only for the check process. Initial dependency addition encountered the pre-existing external pnpm-store location; dependencies were relinked to the ignored worktree-local `.pnpm-store` before installing the test dependencies. No global configuration was changed.

## Limits / integration notes

- Node 22 is installed while contracts request Node 24; the engine warning remains. Vite emits the existing >500 kB bundle-size warning. Neither prevented verification.
- No live backend, real SSE server, or browser walkthrough was exercised. New lifecycle/dialog tests mount React under jsdom; transports are mocked at fetch/client boundaries.
- Backend projections must supply `canTakeOver: true` to offer approval takeover and `planRunId` to offer plan-step corrections. Both fields are additive/optional and fail closed when absent.
- The manager should include the web package/lockfile test-dependency changes along with the staff sources, additive contracts, and regenerated OpenAPI. All work remains uncommitted as requested.
