# W-tooling-fix1 — implementation and verification report

Date: 2026-11-28. Worktree: `D:\Arbio-Station\.wt\w-tooling`, branch `rb/w-tooling`.
Changes are left uncommitted for the integration manager, as requested. No branch changes, commits, pushes, index writes, dependency changes, or lockfile edits were made.

## Implemented

- `.github/workflows/ci.yml`: every `uses:` now has a full 40-character commit SHA and exact release-version comment. Checkout has `persist-credentials: false`; `permissions: contents: read` remains.
- `package.json`, `apps/api/package.json`, `apps/voice/package.json`, `apps/web/package.json`, `packages/api-client/package.json`, `packages/tickets/package.json`: Node engine floor is `>=22.7`.
- `.env.example`, `docs/tooling.md`: documented local Node floor is `>=22.7`. `.githooks/pre-commit` checks both the major and minor version so 22.0–22.6 are rejected while 22.7+ and later majors pass.
- `scripts/dev.mjs`: `stopChild` races child exit against a 5-second grace period, escalates POSIX process groups to SIGKILL or Windows process trees to `taskkill /T /F`, and bounds the post-force exit wait to another 5 seconds. Timers are cleared in `finally`; a failed force attempt reports failure. `stop` shuts down children concurrently.
- `scripts/e2e-local.ts`: idempotent async `stop` uses the same grace/escalation/bounded-exit pattern for the API. Signal-triggered shutdown rejection is handled until the main `finally` observes it. An outer `finally` removes the temporary credential directory even if setup, spawn, or shutdown fails; an inner `finally` unregisters signal handlers.
- `package.json`: added `verify:scripts` and placed it first in `verify`. It runs `node --check scripts/dev.mjs`, `node --experimental-transform-types --check scripts/check-env.ts`, and the equivalent syntax check for `scripts/e2e-local.ts`.
- `docs/tooling.md`: documented script checks and the shutdown grace period. Addressed the voice-checker review nit through its suggested documentation option: validation covers documented keys plus server/provider config, and does not validate API intake integration or MCP roles. Placeholder web/voice lint coverage remains explicitly documented.

## Official action tag evidence

Looked up directly with `git ls-remote https://github.com/<owner>/<repo>.git 'refs/tags/<version>*'`:

```text
34e114876b0b11c390a56381ad16ebd13914f8d5 refs/tags/v4.3.1                 (actions/checkout)
9fd676a19091d4595eefd76e4bd31c97133911f1 refs/tags/v4.2.0                 (pnpm/action-setup, annotated tag object)
41ff72655975bd51cab0327fa583b6e92b6d3061 refs/tags/v4.2.0^{}              (pnpm/action-setup, dereferenced commit USED)
49933ea5288caeca8642d1e84afbd3f7d6820020 refs/tags/v4.4.0                 (actions/setup-node)
```

Release references: [checkout v4.3.1](https://github.com/actions/checkout/releases/tag/v4.3.1), [pnpm/action-setup v4.2.0](https://github.com/pnpm/action-setup/releases/tag/v4.2.0), [setup-node v4.4.0](https://github.com/actions/setup-node/releases/tag/v4.4.0).

## Verification setup and targeted checks

Windows, Node `v22.23.2`, pnpm `10.30.3`. pnpm was initially absent from PATH, and Corepack's default cache write was denied. Used temporary Corepack cache and shims (no repo configuration edits):

```powershell
$env:COREPACK_HOME = Join-Path $env:TEMP 'arbio-tooling-corepack'
$shimDir = Join-Path $env:TEMP 'arbio-tooling-shims'
New-Item -ItemType Directory -Force -Path $shimDir | Out-Null
corepack enable pnpm --install-directory $shimDir
$env:PATH = "$shimDir;$env:PATH"
pnpm verify
```

The existing node_modules was reused; no install was needed. Its store remains `$TEMP/arbio-tooling-store/v10`.

- `pnpm verify:scripts`: PASS (also rerun after the final script edits).
- `git diff --check`: PASS.
- Static action-pin validation: PASS; all 3 workflow actions have 40-character lowercase hex SHAs and `# vX.Y.Z` comments.
- Controlled shutdown fixtures: PASS, 14 cases. Executed actual extracted shutdown functions with mocked children/spawn and accelerated timers that assert the configured delay is 5000 ms. Covered dev/e2e × Windows/POSIX × graceful/forced/failed-force exit (12 cases), including timer cleanup. Also executed the e2e `main` with forced-stop failure and synchronous spawn failure and asserted temporary-directory cleanup in both cases. These are controlled branch checks, not real POSIX or Windows process-tree integration tests. Harness: `$TEMP/arbio-tooling-shutdown-smoke.mjs`; output: `W-tooling-fix1-shutdown.log` beside this report.

## Initial full verification — FAIL, exit 1

Build, typecheck, lint and script syntax checks passed. Tickets passed 37 files / 265 tests; API-client passed 1 file / 5 tests. API passed 149 tests, with two 20-second timeouts in the existing `test/review-fixes.test.ts` (lines 69 and 84). Recursive execution stopped before web/voice tests. No assertions or timeouts were changed.

Initial full log: `W-tooling-fix1-verify.log` beside this report. Tail:

```text
apps/api test:      70|     await advance(t, jonas, '2026-11-28T14:15:00+01:00');
apps/api test:      71|     expect((await shower()).priority).toBe('low');
apps/api test: ????????????????????????[1/2]?
apps/api test:  FAIL  test/review-fixes.test.ts > review: the demo path (S07 priority jump, S02 lockout) behaves like the rules say > S02 23:47: Daniel’s lockout stays urgent and is ONE ticket with the proactive lock case [review 1, 10]
apps/api test: TestTimeoutError: Test timed out in 20000ms.
apps/api test: If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".
apps/api test:  ? test/review-fixes.test.ts:84:3
apps/api test:      82|   });
apps/api test:      83|
apps/api test:      84|   it('S02 23:47: Daniel’s lockout stays urgent and is ONE ticket with …
apps/api test:        |   ^
apps/api test:      85|     await advance(t, jonas, '2026-11-28T23:50:00+01:00');
apps/api test:      86|     const daniel = (await ticketsOf(t, DANIEL)).filter((c) => c.catego…
apps/api test: ????????????????????????[2/2]?
apps/api test:  Test Files  1 failed | 20 passed (21)
apps/api test:       Tests  2 failed | 149 passed (151)
apps/api test:    Start at  22:03:11
apps/api test:    Duration  152.48s (tests 88%, import 11%, transform 1%)
apps/api test: Failed
D:\Arbio-Station\.wt\w-tooling\apps\api:
?ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL? @arbio-station/api@0.1.0 test: `vitest run`
Exit status 1
?ELIFECYCLE? Test failed. See above for more details.
?ELIFECYCLE? Command failed with exit code 1.
```

Targeted retry: `pnpm --filter @arbio-station/api exec vitest run test/review-fixes.test.ts` — PASS, exit 0:

```text
 Test Files  1 passed (1)
      Tests  10 passed (10)
   Duration  33.81s (tests 94%, import 5%, transform 1%)
```

Targeted log: `W-tooling-fix1-api-retry.log`. This is evidence that the timeout failures did not reproduce in isolation; it does not establish their root cause.

## Final full verification retry — PASS, exit 0

Command: `pnpm verify` (same temporary Corepack setup above). All five workspace builds, typechecks, lint commands, and test suites completed. **128 test files / 999 tests passed**. Web/voice lint remains the pre-existing placeholder implementation, as documented. The retry used the same test configuration, with no assertion, timeout, or worker-limit changes.

Full final log: `W-tooling-fix1-verify-retry.log` beside this report. Actual tail:

```text
> arbio-station@ test D:\Arbio-Station\.wt\w-tooling
> pnpm -r test

Scope: 5 of 6 workspace projects
packages/tickets test$ vitest run
packages/tickets test:  RUN  v5.1.2 D:/Arbio-Station/.wt/w-tooling/packages/tickets
packages/tickets test:  Test Files  37 passed (37)
packages/tickets test:       Tests  265 passed (265)
packages/tickets test:    Start at  22:07:16
packages/tickets test:    Duration  5.57s (tests 55%, import 37%, transform 7%, worker 1%)
packages/tickets test:     Isolate  37 workers spawned · ~452ms startup each (spawn + environment, per file)
packages/tickets test:              at least ~663ms faster with isolate: false — reuses workers across files instead of one per file
packages/tickets test: Done
packages/api-client test$ vitest run
apps/api test$ vitest run
apps/api test:  RUN  v5.1.2 D:/Arbio-Station/.wt/w-tooling/apps/api
packages/api-client test:  RUN  v5.1.2 D:/Arbio-Station/.wt/w-tooling/packages/api-client
packages/api-client test:  Test Files  1 passed (1)
packages/api-client test:       Tests  5 passed (5)
packages/api-client test:    Start at  22:07:22
packages/api-client test:    Duration  843ms (import 47%, transform 41%, tests 10%, worker 2%)
packages/api-client test: Done
apps/api test:  Test Files  21 passed (21)
apps/api test:       Tests  151 passed (151)
apps/api test:    Start at  22:07:22
apps/api test:    Duration  115.36s (tests 86%, import 13%)
apps/api test: Done
apps/voice test$ vitest run
apps/web test$ vitest run
apps/web test:  RUN  v5.1.2 D:/Arbio-Station/.wt/w-tooling/apps/web
apps/voice test:  RUN  v5.1.2 D:/Arbio-Station/.wt/w-tooling/apps/voice
apps/web test:  Test Files  22 passed (22)
apps/web test:       Tests  125 passed (125)
apps/web test:    Start at  22:09:20
apps/web test:    Duration  8.34s (transform 39%, tests 35%, import 24%, worker 2%)
apps/web test:     Isolate  22 workers spawned · ~1.13s startup each (spawn + environment, per file)
apps/web test:              at least ~526ms faster with isolate: false — reuses workers across files instead of one per file
apps/web test: Done
apps/voice test:  Test Files  47 passed (47)
apps/voice test:       Tests  453 passed (453)
apps/voice test:    Start at  22:09:20
apps/voice test:    Duration  22.40s (import 55%, tests 33%, transform 11%, worker 1%)
apps/voice test:     Isolate  47 workers spawned · ~615ms startup each (spawn + environment, per file)
apps/voice test:              at least ~1.31s faster with isolate: false — reuses workers across files instead of one per file
apps/voice test: Done
```

## Additional real e2e smoke — blocked before startup

`pnpm e2e:local` was attempted both during initial verification and again after the successful full verification. Both exited 1 before the e2e runner loaded: the installed tsx package calls `os.userInfo()`, which fails here with `uv_os_get_passwd returned ENOMEM`. This is the observed runtime error; memory pressure versus sandbox behavior was not established. The script's API startup and real process-tree shutdown therefore were not exercised by these commands. The 14 controlled shutdown/cleanup fixtures described above passed.

Logs: `W-tooling-fix1-e2e.log` and `W-tooling-fix1-e2e-retry.log`. Retry excerpt:

```text
SystemError [ERR_SYSTEM_ERROR]: A system error occurred: uv_os_get_passwd returned ENOMEM (not enough memory)
    at Object.userInfo (node:os:306:11)
    at .../tsx/dist/temporary-directory-Du7LpLp9.mjs:1:659
Node.js v22.23.2
ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL Command "tsx" not found
ELIFECYCLE Command failed with exit code 1.
```

## Handoff limits

- Requested source changes are complete and uncommitted for manager integration. The 12 changed repository files are enumerated in the implementation section above.
- No fresh Aikido scan or hosted GitHub Actions run was performed. The two reported new workflow findings have been addressed in source; a renewed security gate must be run by the manager/reviewer.
- Existing dependency advisories and source findings in Q-W-tooling were outside this fix scope.
- Final `git diff --check` passes. No real credentials were printed or added.
