VERDICT: CHANGES REQUIRED

Reviewed `rb/w1-evidence`, HEAD `33b1755`, against `f765b94` (commits `50b4f65`, `33b1755`), W1 brief/report, S5 data specification, blueprint D/SEC requirements, and Architecture Plan integration discipline. Review only: no source edits, commits, branch changes, or pushes.

| severity | file:line | issue | suggested fix |
|---|---|---|---|
| major | apps/api/src/history/service.ts:139, :480, :559 | **New history bypasses secret scrubbing.** `recordResolution` and `recordFeedback` copy caller text directly into operational rows, source viewer content and searchable evidence (with `aiEligible: true` and `redactions: []`). A synthetic feedback correction containing a door code was returned verbatim by `createContextService().retrieve`. The pack-only scrub tests do not protect the live memory write path; this violates SEC-005 even though seeded S5 text is scrubbed. | Apply a shared vault/scrub pipeline to every free-text history field before persistence, hashing, indexing or returning it. Include original recommendation, rationale, attempted actions and signature fields; match existing tenant vault values as well as contextual detection. Add runtime feedback/resolution canary tests scanning operational rows, sources, evidence and FTS vectors. |
| major | apps/api/src/history/service.ts:354, :392 | **History search bypasses source visibility and AI eligibility.** `searchConversations` joins sources but filters only tenant/query attributes, not source visibility, freshness or `ai_eligible`. Reclassifying an imported conversation source as `restricted` still returns its transcript to a caller with `history:read` and no `evidence:read_restricted`. `searchResolutions` similarly does not consult the source's restrictions. An agent can use this path despite the context service's audience filter. | Apply the shared audience/source restrictions before ranking and returning history hits. Define how history scopes compose with evidence scopes; test restricted sources, ineligible sources for agents, and superseded sources through both history searches. |
| major | apps/api/src/context/service.ts:558, :603 | **Guest source viewer exposes unrelated case identifiers.** After checking access to the source, `getSource` returns every case linked to any evidence from that source, without case authorization or filtering those linked evidence rows. A guest viewing their own conversation received an unrelated synthetic case ID linked by staff. Shared guest FAQs can likewise reveal cases belonging to other stays. | Filter linked cases through a tenant- and actor-aware case authorization/projection port; return no case IDs to guests until that check exists. Also apply evidence visibility to the link join. Add a shared-source/two-reservation test. |
| major | apps/api/src/context/service.ts:184, :214; apps/api/src/history/service.ts:136 | **Default case resolver ignores the tenant.** `legacyTicketTreeAnchors` discards `ctx`, queries a globally keyed legacy table, and returns the title and refs for any supplied case ID. Both services enable it by default. Reproduced: a context with an unrelated tenant receives a synthetic legacy case's private title and reservation ref. Final evidence filtering limits returned evidence to the caller's tenant, but foreign case data has already crossed into query assembly/ranking, and case existence is disclosed. The builder documents this gap; it remains a SEC-001 merge blocker. | Require an injected tenant-aware case resolver, or fail closed for case-based searches until one exists. Keep the legacy resolver behind an explicitly bounded single-tenant adapter that verifies ownership. Add two-tenant case resolution tests. |
| major | apps/api/src/db/evidence-schema.ts:1068; apps/api/drizzle/0004_evidence_layer.sql:11 | **Composite primary keys do not enforce all scope references.** The vault has plain `reservation_id`, `unit_id`, `device_id` and `node_id` columns with no composite foreign keys. Its reservation reference is used for guest reveal authorization. An in-memory update to a reservation ID absent from the tenant succeeds. Other missing concrete references include conversation unit/guest, unit property/city, and history/feedback source IDs. Thus the report's claim that a row cannot reference another tenant's row is too broad. | Add composite `(tenant_id, referenced_id)` foreign keys for concrete relationships, including the vault's authorization-bearing reservation scope. Arrange vault/unit insertion or use deferred constraints for cycles. Validate polymorphic/array relationships in a tenant-scoped writer. Add negative tests with IDs existing only in another tenant, plus nonexistent IDs. |
| minor | apps/api/src/context/service.ts:408, :449, :489 | **Fixed overfetch can silently terminate pagination early.** The SQL limit is applied before the per-source cap. With 100 higher-scoring matching spans from one source and a lower-scoring match from another source, a limit-20 query returns only 2 hits, `nextCursor: null`, and never reaches the second source. There is no bound on spans per conversation/article, so the overfetch multiplier cannot guarantee completeness. | Apply a per-source window/rank in SQL before the final page limit, or continue fetching until enough distinct capped results and a reliable next-page decision are available. Add a long-thread regression test. |

## Verification evidence

Existing dependencies were present and used directly. `pnpm` was not on PATH. A Corepack install attempt used a temporary Corepack home, but aborted before reinstalling dependencies with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`; no lockfile/source changes resulted. The direct tool commands below avoid relying on missing pnpm shims.

From `apps/api`:

```text
node node_modules/vitest/vitest.mjs run test/evidence

Test Files  5 passed (5)
     Tests  50 passed (50)
  Start at  23:57:02
  Duration  33.85s (tests 72%, import 15%, transform 13%)

node node_modules/typescript/bin/tsc --noEmit
(exit 0; no diagnostics)

node node_modules/@biomejs/biome/bin/biome check src/context src/history src/data/import src/db/evidence-schema.ts src/db/access-secrets.ts test/evidence
Checked 31 files in 73ms. No fixes applied.
(exit 0)
```

Additional read-only review probes used Node 22's `--experimental-transform-types --conditions=source --input-type=module`, with a resolver mapping local `.js` imports to `.ts`. They created migrated **in-memory PGlite** databases, imported the fixture where needed, and closed every database in `finally`; no test/source files or persistent databases were written. Output from the successful assertions:

```text
history plaintext secret returned: true
guest sees unrelated case link: true
history returns restricted source without restricted scope: true
pagination returned rows: 2 next: null later source present: false
vault accepted reservation reference absent from tenant: true
foreign tenant receives legacy case title and refs: true
```

Probe recipes:

1. Call `recordFeedback(staffCtx(), ...)` with a synthetic unique marker plus a synthetic door-code sentence in `correction`; retrieve the marker and check whether the numeric value survives in the excerpt. It does.
2. Retrieve the guest's own conversation evidence (`rsv-198d6c3f0eda`), staff-link it to `cas_otherguest0001`, then call `getSource` as that guest. The returned `linkedCaseIds` contains the unrelated ID.
3. Mark that conversation source `visibility = 'restricted', ai_eligible = false`; call `searchConversations(staffCtx(), { reservationId: 'rsv-198d6c3f0eda' })`. The source still appears without restricted scope.
4. Clone one evidence span 100 times with the same unique query marker and authority 1; add a matching span from a second source with authority 0.1. `rankEvidence(..., {limit:20})` returns two hits and no cursor, omitting the second source.
5. Update an existing vault row to a nonexistent reservation ID. No foreign-key violation occurs.
6. Insert a synthetic legacy `ticket_tree` case and invoke `legacyTicketTreeAnchors` with an unrelated tenant. Its title and reservation refs are returned.

Early probe harness attempts encountered a tsx OS-user lookup error and two probe-construction errors (SQL JSON quoting and a missing synthetic `captured_at`); these were corrected in subsequent probes. They were not attributed to branch code. The secret, link and visibility results were observed before the latter probe-construction failure and pagination was then rerun successfully separately.

## Focus-area assessment

- **S5 scrub coverage:** The 50 passing tests exercise S5 free-text shapes (automated messages, keybox/building/locker codes, stale Wi-Fi knowledge and December ops email), structured property check-in defaults, unit Wi-Fi passwords and smart-lock codes. The import test scans all public columns including JSONB/FTS, with independently gathered raw values and a positive control. I found no surviving seeded S5 access value in that verification. This does not cover the new live history writes identified above.
- **Vault/key handling:** AES-256-GCM, separate HKDF-derived encryption/MAC keys, keyed fingerprints, secret-ID AAD, and env key length validation are implemented. Deterministic IV derivation includes both secret ID and value; no obvious nonce reuse for different plaintexts found. The app-column grant restriction and audited SECURITY DEFINER reader pass PGlite role tests. Key rotation is explicitly unimplemented, and production env wiring is handed off in the builder report. The SQL function trusts actor/tenant arguments, so authorization still rests on the TS reader; it is not independent DB-level tenant authorization.
- **Migration safety:** 0004 adds tables/indexes; 0005 adds vault grants, its reader and audit triggers. Existing event-store schema/triggers are untouched. Fresh migration and role-grant paths pass on PGlite. Missing referential constraints are listed above. A populated upgrade rehearsal and actual PostgreSQL/postgres.js execution were not performed.
- **FTS:** PGlite retrieval exercises weighted generated tsvectors, GIN definitions, simple/English/German queries, golden S01/S02/S04/S09 ranks and source caps. SQL uses bound query arguments. Actual PostgreSQL validation remains unverified: Docker's CLI is installed but the daemon is unavailable (`open //./pipe/docker_engine: The system cannot find the file specified`); no PostgreSQL URL was supplied or credentials inspected. Do not treat PGlite-only green results as an actual Postgres run.
- **Tests/scope:** No existing assertions were weakened, tests skipped, or timeout increases introduced by these two commits. The existing API config retains 20s test / 120s hook limits. New tests cover many positive/golden cases but do not cover the six failures above. No unrelated routes or event-store paths changed. The additive `device` contract/OpenAPI enum change supports the implemented source type; it is small necessary cross-owner integration work, not material scope creep. SQL data source is a load-once snapshot by documented port constraint; deletion propagation and policy schema are explicitly deferred in the builder report.
- **Security/portability:** No new unsafe shell/spawn use, embedded production credentials, permissive CI changes, or source edits to external worktrees found. The import CLI closes the DB in `finally`. No claim is made that this branch sanitizes arbitrary future live conversation writers, which are owned by another workstream.

Full API suite, independently rerun from `apps/api`:

```text
node node_modules/vitest/vitest.mjs run

Test Files  27 passed (27)
     Tests  208 passed (208)
  Start at  23:59:39
  Duration  217.85s (tests 82%, import 17%, transform 1%)
(exit 0)
```

The reported pre-existing S02 timeout did not recur in this run. No tests or timeout settings were changed. Final `git status --porcelain` in the reviewed worktree is empty. Only this review report was written, in the authorized orchestration report directory.
