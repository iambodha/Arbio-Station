GATE: PASS

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 36 | AIKIDO-2026-875097 | `pnpm-lock.yaml:1918` | PRE-EXISTING | es-module-lexer 2.3.2; matches BEFORE baseline. Package entry exists at f765b94 and is not added by this diff. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | `pnpm-lock.yaml:2428` | PRE-EXISTING | raw-body 3.0.2; matches BEFORE baseline. Package entry exists at f765b94 and is not added by this diff. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | `pnpm-lock.yaml:2772` | PRE-EXISTING | yargs 18.0.0; matches BEFORE baseline. Package entry exists at f765b94 and is not added by this diff. Scanner recommends 18.1.0. |

Date: 2026-11-29. Repository: iambodha/Arbio-Station.
Worktree: `D:\Arbio-Station\.wt\w-express`; branch: `rb/w-express`.
HEAD: `2c0cbcbf8105245ef9065c18dcc12a6f4ff247f6`.
Comparison: `git diff f765b94...HEAD`.

## Gate evidence

- `git diff --name-only f765b94...HEAD` returned 63 changed paths. All still exist; `git diff --numstat f765b94...HEAD` showed no binary files. Excluded only `pnpm-lock.yaml` from source scanning as a lockfile.
- `aikido_scan_paths` ran against the 62 eligible paths below in batches of 50 and 12, with root `D:\Arbio-Station\.wt\w-express` and repository_name `iambodha/Arbio-Station`.
- Batch 1 returned `{"issues":[],"scanned_files":50,"skipped_paths":[]}`.
- Batch 2 returned `{"issues":[],"scanned_files":12,"skipped_paths":[]}`.
- Both `apps/api/package.json` and `pnpm-lock.yaml` changed, so `aikido_oss_dependency_scan` ran on root `package.json` and `pnpm-lock.yaml` using the same root and repository name. It returned exactly the three findings above, with no tool error.
- BEFORE comparison: `D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md` lists the same advisory IDs, scores, package names and versions. Its older lockfile line numbers were 1881, 2391 and 2730 respectively.
- Inspected `git diff f765b94...HEAD -- pnpm-lock.yaml apps/api/package.json` and `git show f765b94:pnpm-lock.yaml`. The lockfile diff changes only API importer dependencies (Hono removed; Express, Helmet and Express types added). None of the three flagged package entries is an added line. Current line numbers above come from `rg -n`; the dependency scanner itself supplied no line numbers.
- NEW findings: 0. PRE-EXISTING findings: 3. No NEW finding has score >= 70.
- Initial `git status --short` and subsequent `git status --porcelain` were empty. No repository edits, commits, branch changes or pushes were performed. This report is the only requested write.

Scanner results establish the requested diff gate, not absence of every vulnerability. Baseline findings outside the diff scan scope were not rescanned.

## Eligible changed files submitted

```text
apps/api/README.md
apps/api/package.json
apps/api/src/agent/routes.ts
apps/api/src/app.ts
apps/api/src/audit/routes.ts
apps/api/src/auth/guest-token.ts
apps/api/src/auth/routes.ts
apps/api/src/auth/staff.ts
apps/api/src/cases/routes.ts
apps/api/src/context.ts
apps/api/src/context/routes.ts
apps/api/src/conversations/routes.ts
apps/api/src/correlation/routes.ts
apps/api/src/errors.ts
apps/api/src/guest/routes.ts
apps/api/src/history/routes.ts
apps/api/src/http/body.ts
apps/api/src/http/handle.ts
apps/api/src/http/headers.ts
apps/api/src/http/idempotency.ts
apps/api/src/http/index.ts
apps/api/src/http/page.ts
apps/api/src/http/request.ts
apps/api/src/http/sse.ts
apps/api/src/http/validate.ts
apps/api/src/index.ts
apps/api/src/intake/routes.ts
apps/api/src/integrations/routes.ts
apps/api/src/jobs/routes.ts
apps/api/src/platform/routes.ts
apps/api/src/policy/routes.ts
apps/api/src/security/body-limit.ts
apps/api/src/security/client-ip.ts
apps/api/src/security/headers.ts
apps/api/src/security/hmac.ts
apps/api/src/security/origin.ts
apps/api/src/security/rate-limit.ts
apps/api/src/security/zen.ts
apps/api/src/station/demo-routes.ts
apps/api/src/station/guest-routes.ts
apps/api/src/station/routes.ts
apps/api/src/stream/routes.ts
apps/api/src/tools/routes.ts
apps/api/src/v1/authorize.ts
apps/api/src/v1/kit.ts
apps/api/src/v1/router.ts
apps/api/src/verification/routes.ts
apps/api/test/audit-routes.test.ts
apps/api/test/auth.test.ts
apps/api/test/guest-token.test.ts
apps/api/test/hardening.test.ts
apps/api/test/health.test.ts
apps/api/test/helpers/app.ts
apps/api/test/helpers/http.ts
apps/api/test/helpers/station.ts
apps/api/test/hmac.test.ts
apps/api/test/http-kit.test.ts
apps/api/test/review-fixes.test.ts
apps/api/test/station.test.ts
apps/api/test/stream.test.ts
apps/api/test/v1-routes.test.ts
apps/api/test/voice-guest-token.test.ts
```

