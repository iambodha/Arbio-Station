VERDICT: CHANGES REQUIRED

| severity | file:line | issue | suggested fix |
|---|---|---|---|
| major | apps/api/src/http/sse.ts:53 | `openSse.write()` discards the boolean returned by `res.write()` and always reports success. A connected client that stops reading therefore causes every later event/replay frame to be queued in Node's writable buffer, with no byte cap or drain handling. Both legacy `/stream` and future v1 streams use this writer. A slow reader can grow API memory for as long as events arrive. The current tests only cover a fast consumer. | Handle backpressure explicitly: await drain with disconnect/error cancellation, or keep a bounded queue and close a slow connection when the cap is exceeded (allowing cursor-based reconnect). Make the send contract reflect the chosen behavior; test a response returning false and a slow/disconnected client. Merely returning false without handling it in `streamFrames` is insufficient. |
| minor | apps/api/src/http/sse.ts:123 | The `sent` Set retains every event ID for the entire live connection. It is only needed to reconcile the replay/live overlap, but continues growing after `live = true`, independently of transport buffering. Long-lived event streams accumulate memory proportional to all events ever delivered. | Bound deduplication to the replay handoff or use a bounded/high-water cursor strategy with documented source ordering. Add coverage for overlap deduplication and bounded bookkeeping after many live frames. |

Reviewed commits: `2805fc3` and `e39c3c3`, against `f765b94` (HEAD `e39c3c3340b3e16dc5653e9f453043946aa645a0`). Reviewer: Codex.

Scope and architecture assessment

- Read the builder brief/report, S1 HTTP inventory, ADR 0005, ownership map, architecture integration discipline, and relevant blueprint security/streaming direction. The explicit Express decision supersedes older Hono references.
- Changes are confined to `apps/api/**` and `pnpm-lock.yaml`. No packages/domain service, database/store/data, web, or voice files changed. Source remained untouched during review; no commits or branch changes made.
- Express 5 replaces API Hono dependencies. Middleware ordering, raw-text HMAC verification, staff/TOTP and guest guards, origin protection, rate limiting, security headers, and path-aware problem responses are preserved in the reviewed implementation. Zen remains the first entry-point import and uses its Express integration.
- `op()` provides the central injectable authorization hook and idempotency-key checks. The all-scopes default is explicitly requested as a temporary pass-through; it is not a completed policy matrix. Missing v1 service verifier fails closed. Resource/tenant authorization still belongs to the future service implementations.
- Better Auth uses `toNodeHandler`, the six explicit endpoint registrations, and token stripping; the added v1 test exercises sign-in, TOTP, session reuse, session-token omission, disallowed sign-up, and sign-out.
- No new shell/spawn behavior, CI permission changes, committed credentials, or obvious new PII logging found in the branch diff. The process-spawn commands used for review were temporary inline verification only.
- Pagination deliberately follows the current contracts/ADR `{data, nextCursor}`. The architecture plan's later `{data, meta}` alignment remains an integration follow-up and should change contracts and consumers together.
- Legacy `/stream` still has no Last-Event-ID replay, as the builder report explicitly acknowledges and the baseline confirms. Only the new reusable v1 helper supplies replay; v1 event endpoints remain 501 skeletons. This is a literal gap against the brief's replay wording, but not a lost baseline capability. Implementing legacy replay needs a retained source/history decision beyond the HTTP conversion.

Tests and assertion review

- Existing assertions in the converted tests are retained. The six auth operations were removed from the skeleton-501 loop because they now run Better Auth, and are covered separately. The other 120 operations remain exercised for their operation IDs and 501 problem bodies; Express router-stack checks compare registrations against OpenAPI.
- No new skipped tests found. `apps/api/test/review-fixes.test.ts:57` raises only the demo replay describe's test timeout from the configured 20 s to 120 s. This is justified for the CPU-heavy replay scenario, keeps its assertions, and is consistent with the builder's reported baseline timing; I did not independently rerun the old Hono baseline. Hook timeout was 120 s in the review run as requested.
- Missing coverage relevant to the findings: writable backpressure, bounded live-stream memory, and replay/live overlap while replay is asynchronous.

Verification evidence

Environment: Windows PowerShell, Node v22.23.2, pnpm 10.30.3 through Corepack. Dependencies were already installed; no install or lockfile mutation was necessary. Plain `pnpm` was absent from PATH, so commands used `$env:COREPACK_HOME='D:\Arbio-Station\orchestration\.corepack'; corepack pnpm ...`.

1. `corepack pnpm --filter @arbio-station/api typecheck` — exit 0:

```text
> @arbio-station/api@0.1.0 typecheck D:\Arbio-Station\.wt\w-express\apps\api
> tsc --noEmit
```

2. `corepack pnpm --filter @arbio-station/api lint` — exit 0:

```text
> @arbio-station/api@0.1.0 lint
> biome check .
Checked 105 files in 174ms. No fixes applied.
```

3. `corepack pnpm --filter @arbio-station/api test --hookTimeout=120000` — exit 0:

```text
 Test Files  23 passed (23)
      Tests  167 passed (167)
   Start at  23:37:18
   Duration  263.72s (tests 81%, import 17%, transform 2%)
```

Corepack commands warn that contracts target Node 24 while this machine runs Node 22; verification still completed successfully.

4. Inline SSE probe against the existing compiled `apps/api/dist/http/sse.js`, whose relevant logic matches the reviewed TypeScript: an EventEmitter response stub returned false for every write; 10,000 subsequent sends were still accepted. A separate 10,000-frame live source instrumented Set additions. Exit 0:

```text
write(false) reported as: true
Writes accepted despite backpressure: 10001
Live ids retained in dedup Set: 10000
```

This is a deterministic helper-level probe, not a measured production heap/load test. The findings are also directly visible in the source at the cited lines.

5. Runtime smoke using existing compiled output: spawned `node dist/index.js` on port 18879 with fresh ephemeral secrets, in-memory PGlite, demo false and Zen disabled; fetched both health endpoints and stopped the child in finally. Exit 0:

```text
/health 200 {"status":"ok","demoMode":false}
/v1/system/health 501 {"type":"not_implemented","title":"Not implemented","status":501,"detail":"getHealth is part of the v1 contract but not implemented yet","instance":"/v1/system/health","requestId":"91a1289c-ef1b-4977-8259-bf58cf0c69c6","operationId":"getHealth"}
Runtime child stopped
```

The source-mode startup/probe attempts using tsx failed before application execution with `uv_os_get_passwd returned ENOMEM`; therefore I do not claim a successful independent `pnpm dev:api` run. The compiled-output smoke is supplemental, not a fresh build verification. No independent production Zen blocking test or Aikido scan was performed; the manager's Aikido merge gate remains required.

Final `git status --short`: empty. Only this requested external review report was written.
