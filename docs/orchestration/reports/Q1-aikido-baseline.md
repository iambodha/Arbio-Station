# Q1 — BEFORE Aikido security baseline

Date: 2026-11-28. Repository: iambodha/Arbio-Station.
Worktree: D:\Arbio-Station\.wt\survey-core.
Revision: `c3401bffbd1bbcebdc65ecc875844dd181723030` (detached integration baseline).

Read-only assessment completed. No source changes, commits, branches changed, or pushes. Initial `git status --short` and final pre-report `git status --porcelain` were empty. This report is the only requested output.

## Tools available and used

Available MCP tools:
- `aikido_scan_paths`: local SAST, Secrets and IaC scans of on-disk files. Used for one initial one-file probe and 13 batches (11 × 50, 1 × 25, 1 × 12).
- `aikido_oss_dependency_scan`: dependency manifest/lockfile scan. Used on root `package.json` and `pnpm-lock.yaml`.
- `aikido_full_scan`: scans supplied content, maximum 50 files. Not used because files exist on disk.
- `aikido_issues_list`: platform issue feed. Not used; historical/dashboard issues would not establish findings at this local revision.

All scan calls used the absolute worktree root and repository name `iambodha/Arbio-Station`. The first call scanned `apps/api/src/index.ts` and returned `{"issues":[],"scanned_files":1,"skipped_paths":[]}`. No sign-in links, approval rejection, paid-subscription errors, or tool errors occurred in the actual scans. Workspace listing's paid-plan requirement is manager-supplied context; no workspace-listing tool was exposed or called here.

## Coverage and reproducibility

587 unique text files submitted to and reported scanned by SAST/Secrets/IaC; 588 file scan occurrences including the repeated initial probe. Every batch returned `skipped_paths: []`. The tool reports aggregate scanned-file counts, not per-file parser support or rule execution, so “scanned” is not proof that every file type received every analysis.

Coverage: apps/api 86; apps/voice 207 (including Python script); apps/web 132; packages/api-client 11; packages/tickets 137; scripts 3; root arbio_data JSON 11. Source priority: API src, voice server src, voice packages, web src, shared packages src, then remaining tests/config/scripts/fixtures.

Selected source/text extensions: ts, tsx, js, jsx, mjs, cjs, json, yaml, yml, toml, html, css, scss, sh, ps1, sql, env, example; Dockerfile/.env*/.npmrc if present; Python script added explicitly. Root synthetic arbio_data JSON also added. Excluded node_modules, graphify-out, .git, dist/build/coverage, lockfiles from source scanning, binary/font/PDF assets, Markdown docs, .gitignore files and test snapshot. Root lockfile scanned separately for dependencies. Other root files outside the requested apps/packages/scripts/data scope were not source-scanned. All submitted paths are listed below.

## Counts by returned severity

Aikido returned numeric `issue_severity` only, with no severity labels or documented score thresholds in these responses. The exact scores are retained rather than assigning unsupported critical/high/medium/low labels.

| Severity score | Source/secrets | Dependencies | Total |
|---|---:|---:|---:|
| 75 | 1 | 0 | 1 |
| 70 | 13 | 0 | 13 |
| 40 | 6 | 0 | 6 |
| 37 | 0 | 1 | 1 |
| 36 | 0 | 1 | 1 |
| 24 | 0 | 1 | 1 |
| 20 | 1 | 0 | 1 |
| 13 | 6 | 0 | 6 |
| 1 | 4 | 0 | 4 |
| **Total** | **31** | **3** | **34** |

These are raw scanner findings, not 34 validated exploitable vulnerabilities. Secret findings include six matching locations in each of two dataset copies, with different scanner scores. Initial probe had zero findings; subsequent complete batches cover that file again.

## Aikido findings

Temporary scanner prefixes were removed from secret finding paths to identify the actual repository files. No secret values or secret snippets are included.

| Severity (score) | Rule/advisory | File:line | Short description | Blueprint |
|---|---|---|---|---|
| 70 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/config.ts:98` | Potential file inclusion/path traversal; see triage. | — |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/recorder.test.ts:25` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/recorder.ts:53` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/apps/server/src/recorder.ts:320` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_node_timing_attack | `apps/voice/packages/context/src/repository.ts:347` | Timing comparison warning in search scoring; false positive on inspection. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/persistence.ts:94` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/persistence.ts:116` | Potential file inclusion/path traversal; see triage. | — |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/store.test.ts:40` | Potential file inclusion/path traversal; see triage. | — |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/store.test.ts:57` | Potential file inclusion/path traversal; see triage. | — |
| 1 | AIK_ts_generic_path_traversal | `apps/voice/packages/core/src/store.test.ts:60` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/packages/v2t-tickets/src/store.ts:151` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/packages/v2t-tickets/src/store.ts:342` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `packages/tickets/src/data/load.ts:25` | Potential file inclusion/path traversal; see triage. | — |
| 75 | AIK_js_prototype_pollution_recursive_func_call | `apps/voice/apps/mcp-server/src/tools.ts:242` | Recursive assignment permits special object keys; review prototype handling. | D-011 / G-004 |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/scripts/voice-audition.ts:507` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/voice/scripts/voice-audition.ts:521` | Potential file inclusion/path traversal; see triage. | — |
| 13 | generic-api-key-sensitive | `apps/voice/fixtures/arbio_data/units.json:65` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 13 | generic-api-key-sensitive | `apps/voice/fixtures/arbio_data/units.json:1048` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 13 | generic-api-key-sensitive | `apps/voice/fixtures/arbio_data/units.json:1498` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 13 | generic-api-key-sensitive | `apps/voice/fixtures/arbio_data/units.json:1717` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 13 | generic-api-key-sensitive | `apps/voice/fixtures/arbio_data/units.json:1967` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 13 | generic-api-key-sensitive | `apps/voice/fixtures/arbio_data/units.json:2191` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 70 | AIK_ts_generic_path_traversal | `apps/web/scripts/extract-fonts.ts:12` | Potential file inclusion/path traversal; see triage. | — |
| 70 | AIK_ts_generic_path_traversal | `apps/web/vite.config.ts:45` | Potential file inclusion/path traversal; see triage. | — |
| 20 | AIK_python_B101 | `apps/voice/scripts/openjev-server.py:88` | Assert skipped under Python optimization; model initialization check. | — |
| 40 | generic-api-key-sensitive | `arbio_data/data/units.json:65` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 40 | generic-api-key-sensitive | `arbio_data/data/units.json:1048` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 40 | generic-api-key-sensitive | `arbio_data/data/units.json:1498` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 40 | generic-api-key-sensitive | `arbio_data/data/units.json:1717` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 40 | generic-api-key-sensitive | `arbio_data/data/units.json:1967` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 40 | generic-api-key-sensitive | `arbio_data/data/units.json:2191` | Generic API key heuristic; redacted inspection identifies synthetic Wi-Fi password. | SEC-003 / SEC-005 / G-004 |
| 36 | AIKIDO-2026-875097 | `pnpm-lock.yaml:1881` | es-module-lexer 2.3.2; Aikido recommends 3.0.0. | O-006 |
| 37 | AIKIDO-2026-274460 | `pnpm-lock.yaml:2391` | raw-body 3.0.2; Aikido recommends 4.0.0. | O-006 |
| 24 | AIKIDO-2026-922647 | `pnpm-lock.yaml:2730` | yargs 18.0.0; Aikido recommends 18.1.0. | O-006 |

Dependency tool returned three advisory IDs and upgrade recommendations, but no CVE identifiers, advisory URLs, vulnerability mechanics, dependency chains, affected-version ranges, or severity labels. These are Aikido advisory results, not independently verified CVEs. Root package.json was submitted alongside the lockfile; all three issues reference the lockfile. Validate compatibility and advisory details before upgrading, especially suggested major-version changes.

## Triage and supplemental redacted evidence

- `apps/voice/apps/mcp-server/src/tools.ts:230–242`, `stripStaffPrivateFieldsDeep`: creates a normal object and recursively assigns arbitrary keys. The displayed key filter does not reject prototype-related keys. This is a credible hardening target; scanner output alone does not establish remote reachability or global Object.prototype mutation.
- `apps/voice/packages/context/src/repository.ts:338–348`, `scoreSection`: compares normalized search keywords and tokens, not authentication secrets. Timing-attack finding is a false positive on inspection; replacing search comparisons with timingSafeEqual is inappropriate.
- `apps/voice/apps/server/src/recorder.ts:286–290`: `open` checks `isSafeId` and resolved path containment. Both recorder warnings should be reviewed with these mitigations; they are not confirmed traversal.
- `apps/voice/packages/core/src/persistence.ts:84–116`: load uses a filename pattern; write checks SESSION_ID and builds paths under sessionsDir with restrictive modes. Existing validation mitigates simple traversal. Symlink/local-filesystem threat review was not performed.
- `apps/voice/apps/server/src/config.ts:75–76,94–104`: `readVonagePrivateKey` reads an operator-configured path and bounds file size. This is intentionally configurable key loading; no attacker-controlled request path was demonstrated.
- `apps/voice/packages/v2t-tickets/src/store.ts:151,342`: reads configured persistence path and writes a temporary sibling, with size/schema checks and file modes. Confirm configuration trust boundary before treating these as vulnerabilities.
- `packages/tickets/src/data/load.ts:24–32`: filenames come from PACK_FILES; review trust of the directory argument. Generic file-reading warning is not a demonstrated arbitrary-file read.
- `apps/web/vite.config.ts:17–45`: development Markdown writer validates both IDs and path containment, with Host/Origin/content-type checks. Those checks materially mitigate the flagged write.
- `apps/web/scripts/extract-fonts.ts:12` and `apps/voice/scripts/voice-audition.ts:507,521`: development script writes; no remote exploit demonstrated.
- Four severity-1 path warnings are in tests. Keep separate from production runtime findings.
- `apps/voice/scripts/openjev-server.py:85–89`: assertion checks model/tokenizer initialization; not shown to be an authorization check. Replace with explicit exception if production runtime requires this invariant.

Supplemental observations below are **not additional Aikido findings** and are excluded from the 34-count total:
- Nonempty synthetic Wi-Fi password fields exist in `arbio_data/data/units.json` at lines 65, 304, 554, 815, 1048, 1281, 1498, 1717, 1967, 2191, and the same lines in `apps/voice/fixtures/arbio_data/units.json`. Aikido flagged only six entries in each copy. Secret type: Wi-Fi password; values omitted.
- `arbio_data/data/smart_locks.json:147` contains a nonempty accessCodes array. Treat it as synthetic access-sensitive data under SEC-005; Aikido did not report it. No claim that these are usable real credentials.
- `apps/web/src/domain/data.ts:1–5` imports units, properties, reservations, smart_locks and knowledge directly from root arbio_data. This is concrete source evidence for G-004 exposure risk, including synthetic password/access data. A production bundle was not built or inspected in this read-only baseline.

## Top 10 rebuild priorities

1. G-004 / SEC-005: remove access-sensitive/internal datasets from frontend imports; serve permission-filtered views through the API. Evidence: web domain/data.ts:1–5 and data findings above.
2. SEC-003 / SEC-005: isolate synthetic Wi-Fi/access fixtures from deployable assets; introduce secret-type redaction and scan checks that also detect hospitality access codes. Rotate only if later investigation establishes real exposed credentials.
3. D-011 / G-004: harden `stripStaffPrivateFieldsDeep` using explicit allowed fields or safe object construction and special-key rejection; verify guest projection cannot inherit attacker-controlled properties.
4. O-006: resolve or validate AIKIDO-2026-274460 (`raw-body` 3.0.2 → suggested 4.0.0).
5. O-006: resolve or validate AIKIDO-2026-875097 (`es-module-lexer` 2.3.2 → suggested 3.0.0).
6. O-006: resolve or validate AIKIDO-2026-922647 (`yargs` 18.0.0 → suggested 18.1.0).
7. Review persistence filesystem boundaries in voice core and v2t store, including trusted configuration, containment and symlink policy; preserve current ID/schema/file-mode checks.
8. Review recorder path handling and private-key path configuration with existing validation; document intended operator-controlled paths and test the actual trust boundaries before suppressing warnings.
9. Replace Python initialization assert with an explicit exception if this script is deployed with optimization.
10. Establish a repeatable O-006 scan baseline with reviewed false-positive suppressions: search-ranking timing warning, test file IO, validated dev Markdown writer, and fixed-path development writes. Do not spend rebuild effort changing safe comparisons or validated file IO solely to silence generic rules.

Priorities combine scanner severity, reachability evidence and blueprint impact; they are not a claim of ten confirmed exploits.

## Limitations and unavailable evidence

- No actual scan call required paid subscription or returned sign-in links. Known workspace-listing paid requirement was not re-tested.
- No dashboard/issue-feed query, hosted repository scan, authenticated pentest, exploit verification, dynamic authorization test, provider credential validation, production bundle analysis, or git-history secret scan was performed.
- No IaC issues were returned for submitted files; this is not full infrastructure coverage.
- File counts and absence of skipped paths confirm tool acceptance, not complete security coverage. Generic secret scanning missed additional known synthetic password fields and access-code array.
- Scan responses contain no engine version, rule-pack version, durable scan ID or scan timestamp. Local date/revision above anchors this report.
- No tests/build/install were needed or run for this read-only baseline. No source remediation attempted.

## Exact submitted source/data paths

```text
apps/api/src/app.ts
apps/api/src/audit/routes.ts
apps/api/src/auth/better-auth.ts
apps/api/src/auth/guest-token.ts
apps/api/src/auth/provision.ts
apps/api/src/auth/routes.ts
apps/api/src/auth/staff.ts
apps/api/src/auth/totp.ts
apps/api/src/bootstrap.ts
apps/api/src/context.ts
apps/api/src/db/client.ts
apps/api/src/db/intake-log.ts
apps/api/src/db/personal-data.ts
apps/api/src/db/read-models.ts
apps/api/src/db/schema.ts
apps/api/src/env.ts
apps/api/src/errors.ts
apps/api/src/index.ts
apps/api/src/logging/logger.ts
apps/api/src/logging/redact.ts
apps/api/src/paths.ts
apps/api/src/scripts/migrate.ts
apps/api/src/scripts/seed.ts
apps/api/src/security/body-limit.ts
apps/api/src/security/client-ip.ts
apps/api/src/security/headers.ts
apps/api/src/security/hmac.ts
apps/api/src/security/origin.ts
apps/api/src/security/rate-limit.ts
apps/api/src/security/zen.ts
apps/api/src/station/demo-routes.ts
apps/api/src/station/demo.ts
apps/api/src/station/errors.ts
apps/api/src/station/guest-routes.ts
apps/api/src/station/holder.ts
apps/api/src/station/projector.ts
apps/api/src/station/routes.ts
apps/api/src/station/runtime.ts
apps/api/src/station/station.ts
apps/api/src/store/canonical-json.ts
apps/api/src/store/hash-chain.ts
apps/api/src/store/postgres-event-store.ts
apps/api/src/stream/bus.ts
apps/api/src/stream/routes.ts
apps/voice/apps/server/src/app.test.ts
apps/voice/apps/server/src/app.ts
apps/voice/apps/server/src/arbio/arbio.test.ts
apps/voice/apps/server/src/arbio/bridge.ts
apps/voice/apps/server/src/arbio/codeGuard.ts
apps/voice/apps/server/src/arbio/intents.ts
apps/voice/apps/server/src/arbio/phone.ts
apps/voice/apps/server/src/arbio/reservations.ts
apps/voice/apps/server/src/config.ts
apps/voice/apps/server/src/guards.ts
apps/voice/apps/server/src/index.ts
apps/voice/apps/server/src/recorder.test.ts
apps/voice/apps/server/src/recorder.ts
apps/voice/apps/server/src/socket.ts
apps/voice/apps/server/src/v2t.ts
apps/voice/apps/server/src/wiring.ts
apps/voice/packages/arbio-ops/src/arbio-ops.test.ts
apps/voice/packages/arbio-ops/src/conflicts.ts
apps/voice/packages/arbio-ops/src/index.ts
apps/voice/packages/arbio-ops/src/loader.ts
apps/voice/packages/arbio-ops/src/occupancy.ts
apps/voice/packages/arbio-ops/src/proactive.ts
apps/voice/packages/arbio-ops/src/roster.ts
apps/voice/packages/arbio-ops/src/store.ts
apps/voice/packages/arbio-ops/src/types.ts
apps/voice/packages/context/src/adapters.test.ts
apps/voice/packages/context/src/adapters/qontext.ts
apps/voice/packages/context/src/adapters/tavily.ts
apps/voice/packages/context/src/errors.ts
apps/voice/packages/context/src/index.ts
apps/voice/packages/context/src/lindenhof-fixtures.test.ts
apps/voice/packages/context/src/local-guidance.test.ts
apps/voice/packages/context/src/local-guidance.ts
apps/voice/packages/context/src/model.ts
apps/voice/packages/context/src/pdf-extract.ts
apps/voice/packages/context/src/repository.test.ts
apps/voice/packages/context/src/repository.ts
apps/voice/packages/context/src/test-support/pdf-fixture.ts
apps/voice/packages/context/src/text-utils.ts
apps/voice/packages/contracts/src/cases.test.ts
apps/voice/packages/contracts/src/cases.ts
apps/voice/packages/contracts/src/index.ts
apps/voice/packages/core/src/capabilities.test.ts
apps/voice/packages/core/src/capabilities.ts
apps/voice/packages/core/src/controller.ts
apps/voice/packages/core/src/export.ts
apps/voice/packages/core/src/guidance.test.ts
apps/voice/packages/core/src/guidance.ts
apps/voice/packages/core/src/index.ts
apps/voice/packages/core/src/limits.ts
apps/voice/packages/core/src/persistence.ts
apps/voice/packages/core/src/ports.ts
apps/voice/packages/core/src/records.ts
apps/voice/packages/core/src/runtime.test.ts
apps/voice/packages/core/src/runtime.ts
apps/voice/packages/core/src/store.test.ts
apps/voice/packages/core/src/store.ts
apps/voice/packages/core/src/testing/fakes.ts
apps/voice/packages/core/src/views.ts
apps/voice/packages/core/src/voice-context.test.ts
apps/voice/packages/prompts/src/index.test.ts
apps/voice/packages/prompts/src/index.ts
apps/voice/packages/prompts/src/interpreter.ts
apps/voice/packages/prompts/src/overlays.ts
apps/voice/packages/prompts/src/supervisor.ts
apps/voice/packages/prompts/src/versions.ts
apps/voice/packages/prompts/src/voice.ts
apps/voice/packages/providers/src/__tests__/gradium-transport.test.ts
apps/voice/packages/providers/src/__tests__/providers.test.ts
apps/voice/packages/providers/src/__tests__/voice-context.test.ts
apps/voice/packages/providers/src/audio.ts
apps/voice/packages/providers/src/health.ts
apps/voice/packages/providers/src/index.ts
apps/voice/packages/providers/src/sanitize.ts
apps/voice/packages/providers/src/supervisor.ts
apps/voice/packages/providers/src/transcription.ts
apps/voice/packages/providers/src/translation.ts
apps/voice/packages/providers/src/voice.ts
apps/voice/packages/providers/src/vonage.ts
apps/voice/packages/providers/src/ws-transport.ts
apps/voice/packages/triage/src/extractor.ts
apps/voice/packages/triage/src/index.ts
apps/voice/packages/triage/src/pipeline.ts
apps/voice/packages/triage/src/policy.ts
apps/voice/packages/triage/src/system-one.ts
apps/voice/packages/triage/src/triage.test.ts
apps/voice/packages/triage/src/triage.ts
apps/voice/packages/triage/src/types.ts
apps/voice/packages/v2t-tickets/src/correlator.ts
apps/voice/packages/v2t-tickets/src/index.ts
apps/voice/packages/v2t-tickets/src/kb-loop.ts
apps/voice/packages/v2t-tickets/src/replay.ts
apps/voice/packages/v2t-tickets/src/service.ts
apps/voice/packages/v2t-tickets/src/store.ts
apps/voice/packages/v2t-tickets/src/tickets.test.ts
apps/voice/packages/v2t-tickets/src/types.ts
apps/web/src/App.tsx
apps/web/src/clients/api/captureOnLoad.ts
apps/web/src/clients/api/config.ts
apps/web/src/clients/api/guestMap.test.ts
apps/web/src/clients/api/guestMap.ts
apps/web/src/clients/api/guestToken.ts
apps/web/src/clients/api/tickets.ts
apps/web/src/clients/index.ts
apps/web/src/clients/mock/deadline.ts
apps/web/src/clients/mock/device.ts
apps/web/src/clients/mock/history.ts
apps/web/src/clients/mock/markdownHook.ts
apps/web/src/clients/mock/notices.ts
apps/web/src/clients/mock/notifications.ts
apps/web/src/clients/mock/requests.test.ts
apps/web/src/clients/mock/requests.ts
apps/web/src/clients/mock/seeds.ts
apps/web/src/clients/mock/store.test.ts
apps/web/src/clients/mock/store.ts
apps/web/src/clients/mock/tickets.test.ts
apps/web/src/clients/mock/tickets.ts
apps/web/src/clients/mock/upload.ts
apps/web/src/clients/mock/voice.ts
apps/web/src/clients/types.ts
apps/web/src/clients/useCaseStream.ts
apps/web/src/clients/voice.test.ts
apps/web/src/clients/voice.ts
apps/web/src/domain/caseMarkdown.test.ts
apps/web/src/domain/caseMarkdown.ts
apps/web/src/domain/clock.ts
apps/web/src/domain/codes.test.ts
apps/web/src/domain/codes.ts
apps/web/src/domain/data.ts
apps/web/src/domain/resolveUnit.test.ts
apps/web/src/domain/resolveUnit.ts
apps/web/src/domain/stage.test.ts
apps/web/src/domain/stage.ts
apps/web/src/domain/stay.test.ts
apps/web/src/domain/stay.ts
apps/web/src/domain/toGuestView.test.ts
apps/web/src/domain/toGuestView.ts
apps/web/src/domain/types.ts
apps/web/src/i18n/device.ts
apps/web/src/i18n/guide.ts
apps/web/src/i18n/history.ts
apps/web/src/i18n/home.ts
apps/web/src/i18n/i18n.test.ts
apps/web/src/i18n/i18n.ts
apps/web/src/i18n/issues.ts
apps/web/src/i18n/more.ts
apps/web/src/i18n/notifications.ts
apps/web/src/i18n/report.ts
apps/web/src/i18n/requests.ts
apps/web/src/i18n/settings.ts
apps/web/src/i18n/shell.ts
apps/web/src/i18n/station.ts
apps/web/src/i18n/stay.ts
apps/web/src/main.tsx
apps/web/src/screens/Device.tsx
apps/web/src/screens/Emergency.tsx
apps/web/src/screens/Entry.tsx
apps/web/src/screens/Guide.tsx
apps/web/src/screens/guide/search.test.ts
apps/web/src/screens/guide/search.ts
apps/web/src/screens/guide/sections.ts
apps/web/src/screens/History.tsx
apps/web/src/screens/Home.tsx
apps/web/src/screens/home/BackupCode.tsx
apps/web/src/screens/home/CodeChangeAlert.tsx
apps/web/src/screens/home/dayPart.test.ts
apps/web/src/screens/home/dayPart.ts
apps/web/src/screens/home/homeSlot.test.ts
apps/web/src/screens/home/homeSlot.ts
apps/web/src/screens/IssueDetail.tsx
apps/web/src/screens/Issues.tsx
apps/web/src/screens/issues/selfFix.test.ts
apps/web/src/screens/issues/selfFix.ts
apps/web/src/screens/issues/stayDays.test.ts
apps/web/src/screens/issues/stayDays.ts
apps/web/src/screens/More.tsx
apps/web/src/screens/NotFound.tsx
apps/web/src/screens/NotificationsPanel.tsx
apps/web/src/screens/ReportProblem.tsx
apps/web/src/screens/Requests.tsx
apps/web/src/screens/requests/catalog.test.ts
apps/web/src/screens/requests/catalog.ts
apps/web/src/screens/requests/Forms.tsx
apps/web/src/screens/Roadmap.tsx
apps/web/src/screens/Settings.tsx
apps/web/src/screens/settings/a11y.css
apps/web/src/screens/settings/a11y.ts
apps/web/src/screens/Station.tsx
apps/web/src/screens/station/commands.test.ts
apps/web/src/screens/station/commands.ts
apps/web/src/screens/station/deviceReadings.test.ts
apps/web/src/screens/station/deviceReadings.ts
apps/web/src/screens/Stay.tsx
apps/web/src/shims/node-fs-promises.ts
apps/web/src/shims/node-path.ts
apps/web/src/staff/api.test.ts
apps/web/src/staff/api.ts
apps/web/src/staff/Buildings.tsx
apps/web/src/staff/Inbox.tsx
apps/web/src/staff/StaffApp.tsx
apps/web/src/staff/TicketTree.tsx
apps/web/src/StayContext.tsx
apps/web/src/styles/ark.css
apps/web/src/ui/AnswerBlock.tsx
apps/web/src/ui/BottomTabs.tsx
apps/web/src/ui/Button.tsx
apps/web/src/ui/ChatLine.tsx
apps/web/src/ui/DemoSwitcher.tsx
apps/web/src/ui/DemoTag.tsx
apps/web/src/ui/Divider.tsx
apps/web/src/ui/EmptyState.tsx
apps/web/src/ui/ErrorState.tsx
apps/web/src/ui/Loading.tsx
apps/web/src/ui/Sheet.tsx
apps/web/src/ui/Shell.tsx
apps/web/src/ui/Sidebar.tsx
apps/web/src/ui/StageList.tsx
apps/web/src/ui/StatusDot.tsx
apps/web/src/ui/TextLink.tsx
apps/web/src/ui/theme.test.ts
apps/web/src/ui/theme.ts
apps/web/src/ui/TopBar.tsx
packages/api-client/src/clients.ts
packages/api-client/src/hmac.ts
packages/api-client/src/http.ts
packages/api-client/src/index.ts
packages/api-client/src/sse.ts
packages/tickets/src/agent/cards.ts
packages/tickets/src/agent/guard.ts
packages/tickets/src/agent/intents.ts
packages/tickets/src/agent/learning-service.ts
packages/tickets/src/agent/learning.ts
packages/tickets/src/agent/planner.ts
packages/tickets/src/agent/proposal-kit.ts
packages/tickets/src/agent/redact.ts
packages/tickets/src/agent/repair-proposals.ts
packages/tickets/src/agent/rule-planner.ts
packages/tickets/src/agent/run-decision.ts
packages/tickets/src/agent/steps.ts
packages/tickets/src/buildings/view.ts
packages/tickets/src/compensation/suggest.ts
packages/tickets/src/config/actions.ts
packages/tickets/src/config/index.ts
packages/tickets/src/config/staff.ts
packages/tickets/src/config/teams.ts
packages/tickets/src/core/availability.ts
packages/tickets/src/core/blockers.ts
packages/tickets/src/core/booking-window.ts
packages/tickets/src/core/context.ts
packages/tickets/src/core/decide-access.ts
packages/tickets/src/core/decide-actions.ts
packages/tickets/src/core/decide-tree.ts
packages/tickets/src/core/decide.ts
packages/tickets/src/core/draft.ts
packages/tickets/src/core/evolve.ts
packages/tickets/src/core/policy.ts
packages/tickets/src/core/queries.ts
packages/tickets/src/core/redact.ts
packages/tickets/src/core/same.ts
packages/tickets/src/core/shift.ts
packages/tickets/src/core/sla.ts
packages/tickets/src/core/tick.ts
packages/tickets/src/core/tree.ts
packages/tickets/src/data/in-memory.ts
packages/tickets/src/data/load.ts
packages/tickets/src/data/schemas.ts
packages/tickets/src/data/source.ts
packages/tickets/src/demo/script.ts
packages/tickets/src/detectors/cleaner-day-off.ts
packages/tickets/src/detectors/cleaning-conflict.ts
packages/tickets/src/detectors/double-booking.ts
packages/tickets/src/detectors/lock-battery.ts
packages/tickets/src/detectors/out-of-order.ts
packages/tickets/src/domain/agent.ts
packages/tickets/src/domain/building.ts
packages/tickets/src/domain/case.ts
packages/tickets/src/domain/commands.ts
packages/tickets/src/domain/common.ts
packages/tickets/src/domain/domain-event.ts
packages/tickets/src/domain/drafts.ts
packages/tickets/src/domain/enums.ts
packages/tickets/src/domain/errors.ts
packages/tickets/src/domain/events.ts
packages/tickets/src/domain/guest-case.ts
packages/tickets/src/domain/intent.ts
packages/tickets/src/domain/learning.ts
packages/tickets/src/domain/priority.ts
packages/tickets/src/domain/station.ts
packages/tickets/src/domain/status.ts
packages/tickets/src/domain/tree.ts
packages/tickets/src/exports/integration.ts
packages/tickets/src/exports/lane-a.ts
packages/tickets/src/exports/lane-b.ts
packages/tickets/src/guest-view/project.ts
packages/tickets/src/guest-view/templates.ts
packages/tickets/src/guest-view/tips.ts
packages/tickets/src/incidents/candidates.ts
packages/tickets/src/index.ts
packages/tickets/src/jobs/cleaning-rules.ts
packages/tickets/src/jobs/job-plan.ts
packages/tickets/src/jobs/job.ts
packages/tickets/src/priority/assess.ts
packages/tickets/src/priority/occupancy.ts
packages/tickets/src/priority/repair.ts
packages/tickets/src/priority/text.ts
packages/tickets/src/relocation/replacement.ts
packages/tickets/src/relocation/window.ts
packages/tickets/src/service/case-service.ts
packages/tickets/src/service/event-store.ts
packages/tickets/src/shared/ids.ts
packages/tickets/src/shared/result.ts
packages/tickets/src/shared/time.ts
packages/tickets/src/simulation/harness.ts
apps/api/.env.example
apps/api/biome.json
apps/api/drizzle.config.ts
apps/api/drizzle/0000_init.sql
apps/api/drizzle/0001_events_append_only.sql
apps/api/drizzle/0002_intake_log.sql
apps/api/drizzle/0003_guest_token_kind.sql
apps/api/drizzle/meta/_journal.json
apps/api/drizzle/meta/0000_snapshot.json
apps/api/drizzle/meta/0001_snapshot.json
apps/api/drizzle/meta/0002_snapshot.json
apps/api/drizzle/meta/0003_snapshot.json
apps/api/package.json
apps/api/test/audit-routes.test.ts
apps/api/test/auth.test.ts
apps/api/test/backup-code.test.ts
apps/api/test/db-schema.test.ts
apps/api/test/demo.test.ts
apps/api/test/deps-smoke.test.ts
apps/api/test/env.test.ts
apps/api/test/event-store.test.ts
apps/api/test/guest-token.test.ts
apps/api/test/hardening.test.ts
apps/api/test/hash-chain.test.ts
apps/api/test/health.test.ts
apps/api/test/helpers/app.ts
apps/api/test/helpers/env.ts
apps/api/test/helpers/events.ts
apps/api/test/helpers/review.ts
apps/api/test/helpers/station.ts
apps/api/test/hmac.test.ts
apps/api/test/logger.test.ts
apps/api/test/read-models.test.ts
apps/api/test/review-fixes.test.ts
apps/api/test/seed.test.ts
apps/api/test/station.test.ts
apps/api/test/stream.test.ts
apps/api/test/voice-guest-token.test.ts
apps/api/test/zen-start.test.ts
apps/api/tsconfig.build.json
apps/api/tsconfig.json
apps/api/vitest.config.ts
apps/voice/.env.example
apps/voice/apps/mcp-server/src/cli.ts
apps/voice/apps/mcp-server/src/index.ts
apps/voice/apps/mcp-server/src/live-handlers.ts
apps/voice/apps/mcp-server/src/mcp-live.test.ts
apps/voice/apps/mcp-server/src/mcp.test.ts
apps/voice/apps/mcp-server/src/server.ts
apps/voice/apps/mcp-server/src/tools.ts
apps/voice/apps/mcp-server/src/types.ts
apps/voice/apps/web/index.html
apps/voice/apps/web/src/App.tsx
apps/voice/apps/web/src/appLoadingCopy.test.ts
apps/voice/apps/web/src/components/captionList.test.ts
apps/voice/apps/web/src/components/CaptionList.tsx
apps/voice/apps/web/src/components/CaseReviewCard.tsx
apps/voice/apps/web/src/components/ConnectionStatus.tsx
apps/voice/apps/web/src/components/DocumentsPanel.tsx
apps/voice/apps/web/src/components/ExportButton.tsx
apps/voice/apps/web/src/components/GuestDevicePreview.tsx
apps/voice/apps/web/src/components/GuestView.tsx
apps/voice/apps/web/src/components/GuidancePanel.tsx
apps/voice/apps/web/src/components/HumanView.tsx
apps/voice/apps/web/src/components/InviteLinks.tsx
apps/voice/apps/web/src/components/LanguagePair.tsx
apps/voice/apps/web/src/components/MediaControls.tsx
apps/voice/apps/web/src/components/ModeControl.tsx
apps/voice/apps/web/src/components/NewSessionControl.tsx
apps/voice/apps/web/src/components/operatorDiagnostics.test.ts
apps/voice/apps/web/src/components/OperatorDiagnostics.tsx
apps/voice/apps/web/src/components/OperatorView.tsx
apps/voice/apps/web/src/components/OriginalAudioPlayer.tsx
apps/voice/apps/web/src/components/sessionCreationForm.test.ts
apps/voice/apps/web/src/components/SessionCreationForm.tsx
apps/voice/apps/web/src/components/SourceCards.tsx
apps/voice/apps/web/src/components/TicketsPanel.tsx
apps/voice/apps/web/src/components/ticketsUi.test.ts
apps/voice/apps/web/src/components/TypedInput.tsx
apps/voice/apps/web/src/components/WorkflowTraceCanvas.tsx
apps/voice/apps/web/src/lib/api.test.ts
apps/voice/apps/web/src/lib/api.ts
apps/voice/apps/web/src/lib/auth.test.ts
apps/voice/apps/web/src/lib/auth.ts
apps/voice/apps/web/src/lib/errorPresentation.test.ts
apps/voice/apps/web/src/lib/errorPresentation.ts
apps/voice/apps/web/src/lib/playbackTransportLoss.test.ts
apps/voice/apps/web/src/lib/playbackTransportLoss.ts
apps/voice/apps/web/src/lib/postStopSuppression.test.ts
apps/voice/apps/web/src/lib/postStopSuppression.ts
apps/voice/apps/web/src/lib/protocol.test.ts
apps/voice/apps/web/src/lib/protocol.ts
apps/voice/apps/web/src/lib/routing.test.ts
apps/voice/apps/web/src/lib/routing.ts
apps/voice/apps/web/src/lib/sessionReducer.test.ts
apps/voice/apps/web/src/lib/sessionReducer.ts
apps/voice/apps/web/src/lib/useSessionController.ts
apps/voice/apps/web/src/lib/wsClient.test.ts
apps/voice/apps/web/src/lib/wsClient.ts
apps/voice/apps/web/src/main.tsx
apps/voice/apps/web/src/media/localPeer.test.ts
apps/voice/apps/web/src/media/localPeer.ts
apps/voice/apps/web/src/media/microphoneCapture.test.ts
apps/voice/apps/web/src/media/microphoneCapture.ts
apps/voice/apps/web/src/media/pcm-capture-worklet.js
apps/voice/apps/web/src/media/pcm.test.ts
apps/voice/apps/web/src/media/pcm.ts
apps/voice/apps/web/src/media/playback.test.ts
apps/voice/apps/web/src/media/playback.ts
apps/voice/apps/web/src/media/playbackController.test.ts
apps/voice/apps/web/src/media/vonageOriginals.test.ts
apps/voice/apps/web/src/media/vonageOriginals.ts
apps/voice/apps/web/src/styles.css
apps/voice/apps/web/vite.config.ts
apps/voice/fixtures/arbio_data/_meta.json
apps/voice/fixtures/arbio_data/cleaning_and_repairs.json
apps/voice/fixtures/arbio_data/conversations.json
apps/voice/fixtures/arbio_data/emails.json
apps/voice/fixtures/arbio_data/knowledge.json
apps/voice/fixtures/arbio_data/people.json
apps/voice/fixtures/arbio_data/properties.json
apps/voice/fixtures/arbio_data/reservations.json
apps/voice/fixtures/arbio_data/situations.json
apps/voice/fixtures/arbio_data/smart_locks.json
apps/voice/fixtures/arbio_data/units.json
apps/voice/fixtures/cases/case-scenarios.json
apps/voice/fixtures/history-resolutions-demo-unit-01.fixture.json
apps/voice/fixtures/history-resolutions-kastanienhof-3b.fixture.json
apps/voice/fixtures/history-resolutions-lindenhof-loft-31.fixture.json
apps/voice/fixtures/house-guide-demo-unit-01.fixture.json
apps/voice/fixtures/house-guide-kastanienhof-3b.fixture.json
apps/voice/fixtures/house-guide-lindenhof-balcony-21.fixture.json
apps/voice/fixtures/house-guide-lindenhof-garden-02.fixture.json
apps/voice/fixtures/house-guide-lindenhof-loft-31.fixture.json
apps/voice/fixtures/house-guide-lindenhof-studio-11.fixture.json
apps/voice/package.json
apps/voice/playwright.config.ts
apps/voice/playwright.vite.config.ts
apps/voice/scripts/check-access.ts
apps/voice/scripts/conversation-quality-smoke.ts
apps/voice/scripts/provider-smoke.ts
apps/voice/scripts/voice-audition.ts
apps/voice/scripts/voice-quality-smoke.ts
apps/voice/scripts/vonage-smoke.ts
apps/voice/tests/browser/rooms.spec.ts
apps/voice/tests/integration/concierge-robot.test.ts
apps/voice/tests/integration/voice-context-tool.test.ts
apps/voice/tests/integration/voice-lifecycle.test.ts
apps/voice/tests/integration/voice-provider-boundaries.test.ts
apps/voice/tests/integration/voice-to-ticket.test.ts
apps/voice/tsconfig.json
apps/voice/vitest.config.ts
apps/web/index.html
apps/web/package.json
apps/web/scripts/extract-fonts.ts
apps/web/tsconfig.json
apps/web/vite.config.ts
apps/web/vitest.config.ts
packages/api-client/biome.json
packages/api-client/package.json
packages/api-client/test/client.test.ts
packages/api-client/tsconfig.build.json
packages/api-client/tsconfig.json
packages/api-client/vitest.config.ts
packages/tickets/biome.json
packages/tickets/package.json
packages/tickets/test/actors.ts
packages/tickets/test/agent/agent-fixtures.ts
packages/tickets/test/agent/cards.test.ts
packages/tickets/test/agent/edit-scope.test.ts
packages/tickets/test/agent/intents.test.ts
packages/tickets/test/agent/learning.test.ts
packages/tickets/test/agent/loop.test.ts
packages/tickets/test/agent/rule-planner.test.ts
packages/tickets/test/approved-by.test.ts
packages/tickets/test/backup-code.test.ts
packages/tickets/test/buildings/view.test.ts
packages/tickets/test/case-lifecycle.test.ts
packages/tickets/test/data-adapter.test.ts
packages/tickets/test/demo/script.test.ts
packages/tickets/test/detectors-lock-and-harness.test.ts
packages/tickets/test/detectors.test.ts
packages/tickets/test/fixtures.ts
packages/tickets/test/guest-view.test.ts
packages/tickets/test/helpers.ts
packages/tickets/test/incidents.test.ts
packages/tickets/test/lane-a-exports.test.ts
packages/tickets/test/live-children.test.ts
packages/tickets/test/next-actor.test.ts
packages/tickets/test/ownership.test.ts
packages/tickets/test/policy.test.ts
packages/tickets/test/priority-floors.test.ts
packages/tickets/test/priority/assess.test.ts
packages/tickets/test/priority/lane-b-fixtures.ts
packages/tickets/test/priority/occupancy.test.ts
packages/tickets/test/redact.test.ts
packages/tickets/test/scenarios/s01.mapping.ts
packages/tickets/test/scenarios/s01.test.ts
packages/tickets/test/scenarios/s04-s02.mapping.ts
packages/tickets/test/scenarios/s04-s02.test.ts
packages/tickets/test/scenarios/s05.test.ts
packages/tickets/test/scenarios/s06.mapping.ts
packages/tickets/test/scenarios/s06.test.ts
packages/tickets/test/scenarios/s07.mapping.ts
packages/tickets/test/scenarios/s07.test.ts
packages/tickets/test/scenarios/s08.test.ts
packages/tickets/test/scenarios/s12.test.ts
packages/tickets/test/step0-contract.test.ts
packages/tickets/test/subticket-blocked-field.test.ts
packages/tickets/test/subticket-lifecycle.test.ts
packages/tickets/test/tick-ownership.test.ts
packages/tickets/test/tick.test.ts
packages/tickets/tsconfig.build.json
packages/tickets/tsconfig.json
packages/tickets/vitest.config.ts
scripts/demo-login.ts
scripts/e2e-local.ts
scripts/e2e.ts
apps/voice/scripts/openjev-server.py
arbio_data/data/_meta.json
arbio_data/data/units.json
arbio_data/data/smart_locks.json
arbio_data/data/situations.json
arbio_data/data/reservations.json
arbio_data/data/properties.json
arbio_data/data/people.json
arbio_data/data/knowledge.json
arbio_data/data/emails.json
arbio_data/data/conversations.json
arbio_data/data/cleaning_and_repairs.json
```

