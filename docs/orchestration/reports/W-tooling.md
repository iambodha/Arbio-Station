# W-tooling — verification, CI and Windows portability

Agent: W-tooling (Codex). Branch: `rb/w-tooling`; base: `c3401bf`. Date: 2026-11-28.

## Scope and changes

- Salvaged only the tooling portions of `wip/integration-uncommitted-2026-11-28`, adapting against current HEAD. No edits under `packages/contracts`, `docs/api`, `docs/adr`, `apps/api/src/v1`, or API module folders. No product implementation was changed. No push or branch switch.
- `apps/api/test/zen-start.test.ts`: CRLF-safe source splitting.
- `apps/api/vitest.config.ts`: `hookTimeout: 120_000`, `maxWorkers: 2`, existing 20-second test timeout retained.
- `apps/voice/packages/core/src/store.test.ts`: skip only the POSIX mode assertion on Windows; raw-token secrecy and reload authentication assertions still execute.
- `apps/voice/packages/providers/src/__tests__/voice-context.test.ts`: three synthetic close callbacks use a test-local Event-based CloseEvent fixture. Node 22 has no global CloseEvent; this fixes two harness failures without modifying provider behavior.
- `scripts/e2e-local.ts`: spawn `process.execPath` with `--import tsx --conditions=source` from the API directory, rather than spawning the Windows pnpm shim. This also avoids a pnpm/tsx CLI process tree. Await API exit before credential-directory cleanup; handle runner spawn errors and remove signal listeners.
- `apps/web/vite.config.ts`: `fileURLToPath` for all three aliases, preserving both current browser shims and existing bind host.
- Root `package.json`: recursive build/typecheck/lint/test automatically include future workspace packages; `verify` runs all four phases, including web and voice builds. `dev` invokes the new `scripts/dev.mjs` runner, which starts API, web and voice server with prefixed output and stops siblings on failure/exit. Windows uses taskkill for process trees, with immediate-child kill fallback when unavailable.
- Root and all five workspace package engines now say `>=22`; `.nvmrc` remains the Node 24 target. `.githooks/pre-commit` permits Node >=22 instead of requiring the exact Node 24 patch release.
- `.env.example`: 58 documented variable names, current voice providers and diagnostic/MCP settings, public web settings, API and e2e settings. Documents separate env files/ports and optional-value omission. Removed obsolete provider names not read by the current apps.
- `scripts/check-env.ts` / `pnpm check:env`: validate a file without inheriting shell credentials, reject undocumented names, delegate API and voice validation to existing typed config functions, validate public web URL/date settings, and suppress parser messages that could echo values. Runs using Node's type transformation because the API EnvError class has a TypeScript parameter property.
- `.github/workflows/ci.yml`: push/PR to main/rebuild; read-only repository permission; pnpm 10.30.3 from packageManager, Node 24, frozen install, pnpm verify.
- `docs/tooling.md`: setup, commands, env files, current lint limitations, opt-in e2e/provider checks.

## Commands and evidence

Machine: Windows PowerShell, `node --version` => `v22.23.2`.

pnpm was absent from PATH. Initial `corepack pnpm --version` hit EPERM writing the default Corepack cache outside this sandbox. Used only temporary tooling directories instead:

```powershell
$env:COREPACK_HOME = Join-Path $env:TEMP 'arbio-tooling-corepack'
$toolBin = Join-Path $env:TEMP 'arbio-tooling-bin'
corepack enable pnpm --install-directory $toolBin
$env:PATH = "$toolBin;$env:PATH"
pnpm install --store-dir "$env:TEMP/arbio-tooling-store"
```

Install exit 0, tail:

```text
. prepare$ git config core.hooksPath .githooks
. prepare: Done
Ignored build scripts: protobufjs@7.6.6.
Done in 51.5s using pnpm v10.30.3
```

No lockfile changes or new dependencies. The protobufjs build-script warning is the existing pnpm allowlist policy; it was not bypassed.

First `pnpm verify`: all builds, typechecks and configured lints passed; tickets 265, API-client 5, API 151, web 125 passed. Voice had 451 passes and two failures, both `ReferenceError: CloseEvent is not defined` at the synthetic onclose callbacks. Fixed the Node 22 test harness only. Focused rerun:

```text
pnpm --filter @arbio-station/voice exec vitest run packages/providers/src/__tests__/voice-context.test.ts
Test Files  1 passed (1)
Tests       14 passed (14)
```

Final `pnpm verify`: **exit 0** on Node 22.23.2. All five workspace builds, typechecks and configured lint scripts passed. **128 test files / 999 tests passed**:

| Workspace | Files | Tests |
|---|---:|---:|
| tickets | 37 | 265 |
| api-client | 1 | 5 |
| api | 21 | 151 |
| web | 22 | 125 |
| voice | 47 | 453 |

Final output tail:

```text
apps/api test:  Test Files  21 passed (21)
apps/api test:       Tests  151 passed (151)
apps/api test:    Duration  147.92s
apps/api test: Done
apps/web test:  Test Files  22 passed (22)
apps/web test:       Tests  125 passed (125)
apps/web test: Done
apps/voice test:  Test Files  47 passed (47)
apps/voice test:       Tests  453 passed (453)
apps/voice test:    Duration  21.78s
apps/voice test: Done
```

No remaining product test failures were observed in this run.

Additional checks:

- Nine temporary env-file probes passed: valid API, missing required API secrets, undocumented variable, malformed secret-bearing origin, incomplete production API config, local voice config without credentials, invalid voice host, valid public web URL, and rejected private VITE_ variable. Every probe also asserts a secret marker is absent from stdout/stderr. Temporary fixtures removed; no real `.env` created or committed.
- Static inventory comparison: `PASS env inventory: 41 API/voice config variables covered (58 total documented names).` Separately inspected direct/dynamic env reads, web VITE_API_URL/VITE_DEMO_NOW and voice CLI/script configuration.
- Dev runner fixture smoke: `PASS dev runner: all commands started with prefixes; sibling processes stopped.` Tested exit propagation and Windows cleanup using three temporary Node child processes. Initial smoke revealed taskkill failure under the sandbox; added immediate-child kill fallback and reran successfully.
- `node --check scripts/dev.mjs`, `node --experimental-transform-types --check scripts/check-env.ts`, and `git diff --check`: passed.

## Remaining limitations and failures

- `pnpm e2e:local` could not reach startup in this restricted Windows process: tsx 4.23.15 calls `os.userInfo()` at import, which fails with `ERR_SYSTEM_ERROR`, `uv_os_get_passwd returned ENOMEM`. An independent bare `node` call to `os.userInfo()` reproduces the same error. Direct `node --import tsx` reproduces it too. This is a sandbox/account-lookup restriction, not a missing installed tsx package or a pnpm-spawn failure. Do not report HTTP e2e success. Full real-app dev startup is likewise unverified here because API/voice rely on tsx; only runner orchestration was smoke-tested.
- Web/voice lint scripts already print “no linter configured”; verify invokes them, but they provide no lint coverage. No replacement lint rules were added in this tooling brief.
- Builds emit existing non-fatal browser-external/module-directive and chunk-size warnings. Browser fixture exposure and node-only domain-barrel packaging remain product architecture work; current shims were preserved.
- Node 24 CI is configured but was not executed locally. All local verification uses Node 22.23.2. GitHub branch protection must be configured by the manager separately.
- The env checker documents and reuses current validation; it does not create the shared simulation/sandbox/live mode, enforce new live-provider policy, provision managed secret storage, rotate secrets, or verify provider credentials. No live/billable provider calls were made.
- Dependency vulnerability/license/SBOM policy, security scanning, contract/eval smoke jobs and managed-secret deployment are broader blueprint items (R-009/O-006/SEC-003), not claimed complete by this install/verify CI change.

## Commits

**None created: Git staging is blocked by the execution sandbox/filesystem.** The verified changes remain unstaged in this worktree. HEAD is still c3401bf; no branch changes or pushes.

The attempted first staging command failed:

```text
git add apps/api/test/zen-start.test.ts apps/api/vitest.config.ts apps/voice/packages/core/src/store.test.ts apps/voice/packages/providers/src/__tests__/voice-context.test.ts apps/web/vite.config.ts scripts/e2e-local.ts
fatal: Unable to create 'D:/Arbio-Station/integration/.git/worktrees/w-tooling/index.lock': Permission denied
```

The subsequent commit attempt hit the same index.lock error. This session cannot request elevated execution. No Git metadata permissions were changed and no hook configuration override persisted. The install prepare step had succeeded earlier; the later index write still fails.

Complete portable patch, including all four new files:

`D:\Arbio-Station\.wt\w-tooling\.data\tooling\W-tooling.patch`

`git apply --reverse --check .data/tooling/W-tooling.patch` passed against the finished worktree, proving it matches the tracked modifications and new files. `git diff --check` passed. The patch and logs are ignored local artifacts; the source changes themselves remain available for the manager to stage/commit.

Suggested small commit groups:

1. `fix(tooling): make Windows and Node 22 test harnesses portable` — the six files in the failed git-add command above.
2. `chore(tooling): verify every workspace and document local configuration` — remaining package manifests, .githooks/pre-commit, .env.example, CI workflow, scripts/dev.mjs, scripts/check-env.ts, docs/tooling.md.

End each commit message with `Co-Authored-By: W-tooling (via Arbio orchestrator)`.

Full local logs (ignored, not committed): `tooling-install.log`, `tooling-verify.log`, `tooling-verify-final.log`, `tooling-voice-focused.log`, `tooling-e2e.log` in this worktree.

