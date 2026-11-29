GATE: FAIL

| score | rule | file:line | NEW/PRE-EXISTING | note |
|---:|---|---|---|---|
| 85 | AIK_express-without-helmet | apps/api/src/app.ts:188 | NEW | express() is an added line in git diff f765b94...HEAD. No matching BEFORE finding. Custom securityHeaders() is installed at app.ts:197 and sets CSP, HSTS, frame and other headers; likely framework-specific heuristic, not proof headers are absent. Retained for the requested gate. |
| 36 | AIKIDO-2026-875097 | pnpm-lock.yaml:1915 | PRE-EXISTING | es-module-lexer 2.3.2; same advisory/version as BEFORE (line 1881). Package definition unchanged by diff. Scanner recommends 3.0.0. |
| 37 | AIKIDO-2026-274460 | pnpm-lock.yaml:2425 | PRE-EXISTING | raw-body 3.0.2; same advisory/version as BEFORE (line 2391). Package definition unchanged by diff. Scanner recommends 4.0.0. |
| 24 | AIKIDO-2026-922647 | pnpm-lock.yaml:2769 | PRE-EXISTING | yargs 18.0.0; same advisory/version as BEFORE (line 2730). Package definition unchanged by diff. Scanner recommends 18.1.0. |

Date: 2026-11-28.
Repository: iambodha/Arbio-Station.
Root: D:\Arbio-Station\.wt\w-express.
Branch: rb/w-express.
HEAD: e39c3c3340b3e16dc5653e9f453043946aa645a0.
Diff: f765b94...HEAD.
BEFORE: D:\Arbio-Station\orchestration\reports\Q1-aikido-baseline.md (revision c3401bffbd1bbcebdc65ecc875844dd181723030).

Gate applied literally: one NEW finding has score >= 70. No false-positive exemption applied. NEW means a scanner finding on an added line, not a verified exploitable vulnerability.

Evidence and coverage:
- git diff --name-only f765b94...HEAD returned 63 paths. All exist; no binary paths. pnpm-lock.yaml excluded from source scan and scanned separately.
- aikido_scan_paths used the absolute root above and repository_name iambodha/Arbio-Station. Batch responses: scanned_files 50 and 12; skipped_paths [] in both. First batch returned only the score-85 finding; second returned issues [].
- Because apps/api/package.json and pnpm-lock.yaml changed, aikido_oss_dependency_scan ran on root package.json + pnpm-lock.yaml, with the same root/repository. Returned exactly the three dependency findings above.
- Dependency scan returned no line numbers; table lines identify current package definitions. Snapshot entries also exist at 3928, 4478, 4815 respectively.
- git diff f765b94...HEAD -- apps/api/src/app.ts apps/api/src/security/headers.ts confirms the added express() line, global securityHeaders() registration, and explicit CSP, HSTS, frame and other headers.
- git diff f765b94...HEAD -- apps/api/package.json pnpm-lock.yaml shows Hono replaced by Express and @types/express added. Lockfile changes are confined to importer entries near lines 22-49; the flagged package definitions are not added lines.
- BEFORE has no apps/api source finding. Its dependency advisory IDs, versions and scores match. Findings outside the changed files were not rescanned and are not declared resolved.
- All scans completed without tool errors. Aggregate counts do not establish per-file parser/rule coverage. No runtime tests run for this read-only scan. No secret values included.
- Initial git status --short was empty. No repository edits, commits, branch changes or pushes performed. Only this requested report was written.

Changed existing text files submitted to source scanning (first 50 = batch 1, final 12 = batch 2):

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

