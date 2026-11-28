VERDICT: APPROVE WITH NITS

Reviewed `rb/w-tooling` at `3ac494d` against `rebuild` (`git diff rebuild...HEAD`, `git log rebuild..HEAD`). The branch implements the requested tooling scope without touching the forbidden W0 paths (`packages/contracts`, `docs/api`, `docs/adr`, `apps/api/src/v1`, API module folders). No product implementation files, lockfile, or dependencies were changed. The builder report says the work was uncommitted, but the branch now contains the two suggested small commits; this review is of the actual committed HEAD.

## Findings

| severity | file:line | issue | suggested fix |
|---|---|---|---|
| minor | `scripts/check-env.ts:41-44` | Voice validation can give false assurance for documented integration variables that are outside `loadServerConfig`/`providerConfigFrom`. For example, a file containing `ARBIO_API_URL=not-a-url` and `ARBIO_MCP_ROLE=super-root` exits 0 with `Environment OK (voice...)` even though the first is not a URL and the second is rejected by the MCP CLI. Secret values were not leaked, but the result is misleading for a validation command. | Validate the `ARBIO_API_URL`/`INTAKE_WEBHOOK_SECRET` pair and URL shape, and reuse/extract the MCP role parser; or explicitly document that the checker validates only key coverage plus server/provider config. |
| minor | `package.json:7,25`, `.env.example:7`, `docs/tooling.md:3-4` | The documented/engine floor is `>=22`, but `pnpm check:env` requires `--experimental-transform-types`, which was added in Node 22.7. Node 22.0-22.6 satisfy the stated engine range but cannot run this new command. | Raise the documented/local floor to Node >=22.7 (or the exact tested 22.x floor), or run the checker through an already-vendored TS runner / avoid transform-only TypeScript syntax. |
| minor | `scripts/e2e-local.ts:91-95`, `scripts/dev.mjs:14-22` | Shutdown relies on SIGTERM/taskkill with no timeout or escalation. If the API hangs while closing (or a POSIX child ignores SIGTERM), `e2e:local` can wait forever at `await apiStopped` and never remove the temporary credential directory; `pnpm dev` can similarly remain waiting on a stubborn child. Normal cleanup did pass my Windows smoke tests, so this is an edge-case robustness gap, not an observed normal-path failure. | Race process exit with a short timeout, then SIGKILL/`taskkill /F`; ensure the temp directory removal still runs, ideally in a nested `finally`. |
| nit | `scripts/dev.mjs`, `scripts/check-env.ts`, `scripts/e2e-local.ts` | The new/changed root tooling scripts have no committed automated coverage and are not typechecked or syntax-checked by `pnpm verify` (the recursive command only enters workspace packages). I manually smoke-tested them, but a future regression would not be caught by CI. | Add a lightweight tooling test or CI step, e.g. `node --check scripts/dev.mjs`, transform-types check for `check-env.ts`, and small fixture tests for env validation/process cleanup. |
| nit | `apps/web/package.json:12`, `apps/voice/package.json:27` | `pnpm verify` does invoke lint in every workspace, but web and voice lint scripts are placeholders (`echo ... no linter configured`). This is pre-existing and transparently documented in `docs/tooling.md`; it still means the new CI lint leg is not real lint coverage for two of five workspaces. | Add actual lint rules for web/voice in a follow-up, or make the merge gate wording explicit that lint coverage is currently partial. |

## Test weakening / skip review

- `apps/api/vitest.config.ts:14-15`: `hookTimeout: 120_000` was explicitly requested for the PGlite hook startup problem and is justified; the existing 20s test timeout was not increased. `maxWorkers: 2` is a parallelism cap, not an assertion weakening, and the full API suite passed.
- `apps/voice/packages/core/src/store.test.ts:42-43`: only the POSIX mode-bit assertion is skipped on Windows. Windows does not expose meaningful POSIX permission bits; the raw-token secrecy and reload authentication assertions still run on every OS. Justified.
- `apps/voice/packages/providers/src/__tests__/voice-context.test.ts:43-45`: the CloseEvent fixture is a portability shim for Node 22. No product assertions were removed or weakened.
- No skipped product tests, blanket timeouts, or weakened assertions were found in the diff.

## Security and scope review

- No secrets found in added lines. I scanned the cumulative diff for common key/token/private-key patterns: no hits. `.env.example` contains placeholders only.
- New process spawning uses argument arrays, not shell interpolation. No obvious path traversal or secret-printing path was introduced.
- GitHub Actions permissions are least-privilege for this job: `contents: read` only.
- The checker suppresses parser details. I verified a malformed origin containing the marker password `supersecretmarker` was rejected without the marker appearing in stdout/stderr.
- `scripts/e2e-local.ts` keeps demo credentials in a fresh temp directory with stdout swallowed; after the passing run, the observed temp directory was removed.
- Scope check: cumulative diff touches only the expected tooling/test/config/docs files listed in the brief. No forbidden W0 paths. No lockfile change and no new dependency.
- I attempted an Aikido local scan of the 18 changed files, but the MCP tool call was rejected in this session, so Aikido cleanliness is not evidenced here. If that is a hard merge gate, run that scan before merge.

## Verification evidence (re-run by reviewer)

Machine: Windows, Node `v22.23.2`, pnpm `10.30.3`. The existing `node_modules` had been created with the temp store, so plain install first aborted with pnpm's non-TTY store-mismatch protection; I reran install against the same store directory. That is an environment artifact, not a branch failure.

### Install

Command:

```sh
pnpm install --frozen-lockfile --store-dir "$TEMP/arbio-tooling-store"
```

Tail:

```text
Already up to date

. prepare$ git config core.hooksPath .githooks
. prepare: Done
Ignored build scripts: protobufjs@7.6.6.
Done in 1.4s using pnpm v10.30.3
```

### `pnpm verify` — PASS, exit 0

The run covered all five non-root workspaces (`Scope: 5 of 6 workspace projects`) for build, typecheck, lint and test. Web and voice production builds both completed. Tail:

```text
packages/tickets test:  Test Files  37 passed (37)
packages/tickets test:       Tests  265 passed (265)
packages/api-client test:  Test Files  1 passed (1)
packages/api-client test:       Tests  5 passed (5)
apps/api test:  Test Files  21 passed (21)
apps/api test:       Tests  151 passed (151)
apps/api test:    Duration  100.56s (tests 86%, import 13%)
apps/web test:  Test Files  22 passed (22)
apps/web test:       Tests  125 passed (125)
apps/voice test:  Test Files  47 passed (47)
apps/voice test:       Tests  453 passed (453)
apps/voice test:    Duration  22.32s (import 47%, tests 45%, transform 7%, worker 1%)
apps/voice test: Done
```

Totals: 128 test files, 999 tests, all passing.

### `pnpm e2e:local` — PASS, exit 0

Tail:

```text
API up on http://localhost:8788 (DEMO_MODE, in-memory)
e2e against http://localhost:8788 (origin http://localhost:5174)
PASS  GET /health answers ok with demoMode: true
PASS  demo credentials from C:\Users\soman\AppData\Local\Temp\arbio-e2e-E8mgkz\demo-credentials.json
PASS  lead jonas.albrecht signs in with password + TOTP
PASS  POST /demo/reset (lead, 2FA)
PASS  POST /guest-links for the S04 reservation → guest token
PASS  signed POST /intake/guest-case for S04 (cold shower, flat 21)
PASS  GET /tickets/cas-000000000002 shows the ticket with owner and next actor
PASS  POST /tickets/:id/escalate → building incident
PASS  an inbox card for the right team
PASS  lena.hartmann confirms the card (POST /decisions, 2FA session)
PASS  GET /guest/status (guest token) reflects the change
PASS  SSE: at least one `event` arrived on /stream during the run

e2e: PASS
```

The printed temp credentials directory was checked afterwards and was removed.

### `pnpm dev` / process cleanup smoke

1. Actual `pnpm dev` with port 5174 deliberately occupied: all three child commands launched through the real pnpm lifecycle, web reported `Port 5174 is already in use`, the runner exited 1, and afterwards there were no listeners on 8787/5174/3001 and no lingering `node.exe` processes whose command line contained this worktree.
2. Direct runner smoke with temporary throwaway API secrets: API, web and voice all came up (`8787`, `5174`, `3001` all open). I then killed the web listener to simulate a child crash. Output tail:

```text
startup ports 8787/5174/3001: all open
web listener pid 21876 -- terminating it to simulate web crash
[web]  ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL  @arbio-station/web@0.1.0 dev: `vite --config vite.config.ts`
[web] Exit status 1
dev exit after web crash 1 null
ports still open after cleanup: none
```

Interactive Ctrl+C delivery was not tested; the child-exit cleanup path was.

### `pnpm check:env` probes

Valid minimal API, voice and web fixture files all passed. Example output:

```text
Environment OK (api; 6 documented variables). Provider connectivity was not tested.
Environment OK (voice; 3 documented variables). Provider connectivity was not tested.
Environment OK (web; 2 documented variables). Provider connectivity was not tested.
```

Negative probes:

```text
# malformed secret-bearing ALLOWED_ORIGINS value
api configuration is invalid. Check the app's typed configuration and .env.example; no values were logged.
exit:1
# secret marker was absent from output

# undocumented variable
Undocumented variables: UNKNOWN_SECRETish
exit:1
# assigned secret value was absent from output
```

The false-positive probe for the first finding also passed incorrectly:

```text
# ARBIO_API_URL=not-a-url, ARBIO_MCP_ROLE=super-root
Environment OK (voice; 3 documented variables). Provider connectivity was not tested.
exit:0
```

### Static checks

```text
git diff --check rebuild...HEAD  => exit 0
node --check scripts/dev.mjs      => exit 0
node --experimental-transform-types --check scripts/check-env.ts => exit 0
```

A static inventory scan of `process.env`, `env.*`, bracket access, `import.meta.env`, and the API zod schema found no application-read variable missing from root `.env.example` (58 documented names; the only names not direct literal matches were explained by indirection/library use: `AIKIDO_TOKEN`, `MCP_ROLE`, `VITE_API_URL`, `VITE_DEMO_NOW`).

## Remaining caveats

- GitHub Actions itself was not executed; the workflow was reviewed statically. Local verification used Node 22.23.2, while CI correctly targets Node 24.
- The existing non-fatal bundle chunk-size and module-directive warnings remain. They are product/build warnings, not regressions from this branch.
- The wider blueprint items (dependency/SBOM policy, security scanning in CI, managed-secret deployment, live-provider validation) remain outside this brief and are not claimed complete.
