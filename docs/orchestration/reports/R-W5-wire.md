VERDICT: CHANGES REQUIRED

Reviewed the uncommitted `rb/w5-wire` working tree against `briefs/W5-wire.md`, `reports/W5-wire.md`, S7 §§4-5, and the integration discipline. I did not edit source, commit, push, or switch branches.

The transport/mapping work is substantial and mostly contract-faithful, the additive contract surface is in scope, mocked-fetch/SSE tests are meaningful, and all requested verification commands pass locally. However, two correctness issues should be fixed before merge: feedback is persistently mis-targeted, and SSE terminal client errors can retry forever instead of surfacing. The riskiest React race changes also remain untested.

## Findings

| severity | file:line | issue | suggested fix |
|---|---|---|---|
| major | `apps/web/src/staff/case-workspace/copilot/CorrectStation.tsx:37-40` | **Every correction is falsely recorded as feedback about the case brief.** The dialog is launched from the copilot and covers wrong recommendations, missing evidence, wrong facts and tone, but always sends `target: { kind: 'case_brief', id: caseId }`. S7 required the canonical `{kind,id}` target to identify the actual run/plan/action/approval/message, with `case_brief` only when the brief is really being corrected; it explicitly said not to substitute another/current ID. This corrupts the learning/evaluation evidence stream while appearing to satisfy the “targeted feedback” requirement. | Thread the real target into `CorrectStation` from the copilot message/run/action/approval being corrected (including `runId`/`originalRecommendation` when available), or provide an explicit target selector. Use `case_brief` only for corrections initiated from the brief. Add a request-shape test for a non-brief target. |
| major | `apps/web/src/staff/api/sse.ts:104-116` | **Most non-auth 4xx stream failures retry forever.** Only 401/403/501/502 are terminal. A 404 (unknown/deleted case or run), 422, or a 400 that is not actually cursor expiry enters the reconnect loop indefinitely; `onProblem` is never called and the UI can sit in reconnecting/stale rather than showing the real failure. The cursor-recovery branch at `sse.ts:70-73` also treats any 400/410 with a cursor as expiry without checking the problem `type`. | Parse/preserve the problem type. Clear the cursor only for `cursor_invalid` (or the contract-documented expiry status); retry network loss, 408/429 and appropriate 5xx; treat other 4xx as terminal and report them through `onProblem`. Add tests for 404 and non-cursor 400. |
| minor | `apps/web/src/staff/case-workspace/useWorkspace.ts:53-122` | **The highest-risk React race/idempotency changes have no direct regression tests.** There is no `useWorkspace`, `renderHook`, mounted lifecycle, changed-payload-key, or A→B case-switch test in `apps/web/src/staff/**`. The builder states this honestly, but S7 explicitly called for A→B fetch/decision/stream coverage and a changed-body-after-timeout test. The implementation is intricate enough that typechecking and API-client tests do not establish it. | Add mounted/hook tests covering: old case stream/mutation cannot alter the new case; pending/asking reset correctly; unchanged retry reuses the key; changed decision/copilot payload uses a new key. |
| minor | `apps/web/src/staff/case-workspace/CaseWorkspace.tsx:65-67` | **Take-over affordance is inferred from rejection capability.** In API mode `canTakeOver` is true when `allowedDecisions` contains `reject`. That is not a contractually documented takeover permission, even if the current endpoints happen to share a broad scope. It can show a consequential control the server has not explicitly granted. | Hide takeover when the contract does not assert it, or add an additive optional per-approval `allowedActions`/`canTakeOver` projection and use that. At minimum document why rejection capability is a safe proxy. |
| minor | `apps/web/src/staff/api/http.ts:80-81` | **Aborts during response parsing are misreported as protocol errors.** The same `catch` covers `response.json()`, schema validation and `signal.throwIfAborted()`. If cancellation happens after headers but before/during body parsing, callers receive `502 Invalid API response` rather than the original abort. | Check `signal.aborted` in the catch and rethrow the abort; keep schema/JSON failures mapped to 502. Add an abort-after-response test. |
| nit | `apps/web/src/staff/api/http.ts:34-35,79-81` | **Success status is not checked against the operation definition.** Any 2xx with a matching JSON body is accepted, although the contract distinguishes 200/201/202 and 202 has important “accepted, not done” semantics. | Compare `response.status` with `operation(id).success.status` before schema validation, or consciously document the leniency. |
| nit | `packages/contracts/src/projections/staff.ts:80-82` | The additive `OperationsRow.channel` field still does not document the “primary conversation” semantics requested by S7. A case can have several linked conversations, so backend implementers cannot tell which channel this is. | Add a schema/OpenAPI description defining primary/latest conversation semantics, or omit the field until that is decided. |

## Scope, security and UI-intent review

- Scope is otherwise good. Product changes stay within `apps/web/src/staff/**`, additive `packages/contracts` fields/query/page metadata, and regenerated `docs/api/openapi.yaml`, as the brief allowed. I saw no edits outside those paths in the reviewed diff.
- The human's mock behavior is broadly preserved. `mock/client.ts` and `mock/fixtures.ts` only redirect types to `mock/types.ts`; no fixture mutation semantics were rewritten. UI changes are mostly the S7 class-(c) adjustments needed for canonical enums/nullability, required reasons, takeover identity, provenance and command bodies.
- The class-(c) planner/action rendering in `CaseWorkspace.tsx:58-59` is functional but visually rough compared with the human workspace polish. I do not consider that a blocker because it replaces fabricated ordered steps with authoritative data and the API is still 501.
- I found no secrets, access codes, token logging, `dangerouslySetInnerHTML`, unsafe shell/process use, or path traversal in the new staff API client. Source content is rendered as React text. Secret evidence/source responses fail closed in `api/map.ts`.
- No test skips, `.only`, or timeout increases were found in the changed staff tests. The `CopilotPanel` assertion change reflects the new permission-aware resume behavior. The `Timeline` date change is not an assertion weakening; it avoids constructing an artificial fixed time while still checking today-vs-older rendering.
- The API tests are not superficial snapshots: they cover request method/path/headers/body, canonical filters, exact ETag/no-retry behavior, malformed/401/501 responses, copilot final/citation/run outcomes, pagination dedupe, SSE framing/reconnect/expiry/heartbeat/refcounting, and stream 501. The gaps are the React lifecycle tests and the 4xx-stream cases above.

## Verification evidence (re-run by reviewer)

Runtime warning on this machine: Node `v22.23.2` while packages request Node `24.x`; same limitation as the builder report. Commands run in `D:\Arbio-Station\.wt\w5-wire` with Corepack pnpm 10.30.3.

```text
corepack pnpm --filter @arbio-station/web typecheck
> @arbio-station/web@0.1.0 typecheck
> tsc --noEmit
EXIT 0
```

```text
corepack pnpm --filter @arbio-station/web test
RUN  v5.1.2 D:/Arbio-Station/.wt/w5-wire/apps/web
Test Files  34 passed (34)
     Tests  209 passed (209)
Duration  8.33s
EXIT 0
```

```text
corepack pnpm --filter @arbio-station/web build
vite v8.4.0 building client environment for production...
✓ 2601 modules transformed.
../../dist/guest/assets/index-Dv47BgX8.js   1,168.16 kB │ gzip: 314.35 kB
(!) Some chunks are larger than 500 kB after minification.
✓ built in 1.46s
EXIT 0
```

```text
corepack pnpm --filter @arbio-station/contracts check
> pnpm typecheck && pnpm lint && pnpm test
biome: Checked 43 files in 53ms. No fixes applied.
RUN  v5.1.2 D:/Arbio-Station/.wt/w5-wire/packages/contracts
Test Files  6 passed (6)
     Tests  60 passed (60)
EXIT 0
```

```text
git diff --check a53ee0b
EXIT 0
```

No live backend, browser walkthrough, mounted React lifecycle test, or real SSE server was available/exercised; the green results are mocked-boundary and build/test evidence only.
