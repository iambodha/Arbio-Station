# W1 — Evidence layer: Postgres schema, importer with secret vaulting, context + history services

- Worktree `D:\Arbio-Station\.wt\w1-evidence`, branch `rb/w1-evidence` (not pushed)
- Commits (on top of `f765b94`):
  - `50b4f65` feat(evidence): tenant-scoped evidence schema, access-secret vault and pack importer
  - `33b1755` feat(context,history): hybrid permission-aware retrieval, SQL ArbioDataSource, history engine
- Both commits went through the pre-commit hook (`pnpm check`) green: api 208/208, tickets 265, voice 453,
  web 125, contracts 47, api-client 5. `pnpm verify:scripts && build && typecheck && lint` also green.

## TL;DR

| Brief item | Status | Where |
|---|---|---|
| 1. Schema + migration | done, migrations `0004_evidence_layer.sql` (generated) + `0005_evidence_grants_and_vault.sql` (hand-written) | `apps/api/src/db/evidence-schema.ts`, `apps/api/drizzle/` |
| 2. Tenant decision | done: `ten_` + the 32 hex digits of `organisationId` → `ten_7f3c2a105b8e4c619d2f0a1b2c3d4e5f` | `data/import/ids.ts` `tenantIdFromOrganisationId` |
| 3. Importer + `import:pack` + scrubbing | done, idempotent (re-run reports `changed:false`, identical checksums), every column of every table scanned for raw secrets in tests | `apps/api/src/data/import/*` |
| 4. SQL `ArbioDataSource` | done, proven identical to the JSON source on every port method (with legacy reveal) | `apps/api/src/context/sql-data-source.ts` |
| 5. Context service | done: `retrieve`, `rankEvidence`, `getSource`, `linkEvidence` | `apps/api/src/context/service.ts` |
| 6. History service | done: `searchResolutions`, `searchConversations`, `recordResolution`, `recordFeedback`, `listFeedback` | `apps/api/src/history/service.ts` |
| 7. Golden retrieval tests | done for S01, S02, S04, S09 + guest-audience leak tests | `apps/api/test/evidence/context.test.ts` |

No `routes.ts`, `app.ts`, `v1/**` or `test/helpers/**` touched. The event store, its trigger and `schema.ts` are untouched.

## 1. Schema (`apps/api/src/db/evidence-schema.ts`)

`client.ts` now merges `schema.ts` + `evidence-schema.ts` into the Drizzle schema, and `drizzle.config.ts`
lists both files. Rules that hold for every new table:

- **SEC-001**: every table has `tenant_id → tenants.id`. Primary keys are `(tenant_id, id)` and foreign keys
  are composite, so a row cannot reference another tenant's row.
- `created_at`, plus `source_lineage` jsonb `{sourceSystem, sourceFile, sourceRecordId, sourcePath,
  snapshotAt, importBatchId, contentSha256}`. The hash is over the scrubbed row, never over raw records:
  a plain hash of a 6-digit PIN record could be brute-forced.
- Full-text search: generated weighted `search_vector` (`simple` + `english` + `german` per field, A–D weights
  per S5 §6.2) with GIN indexes. Verified on PGlite 0.6.1. `array_to_string` is not immutable, so tags are
  stored as a text column.

Tables:

| Table | Notes |
|---|---|
| `tenants` | id check `^ten_…`, `external_org_id`, tz, language, runtime_mode |
| `import_runs` | batch id `imp_<hash(tenant, pack checksum)>`, scrubbed `_meta`, per-file sha256 |
| `properties` | city / property / building layers in one table (matches the contract `Property.layer`), self-FK parent, `street_key` for e-mail resolution, scrubbed `access_steps`, notes, FAQs, house rules |
| `units`, `unit_equipment` | `wifi_ssid` plus a `wifi_secret_id` pointing into the vault (no password column) |
| `guests` | PII only, deduped by lower-cased e-mail (94 guests / 95 reservations), never in FTS |
| `reservations` | `check_in_at`/`check_out_at` in UTC + tz, party, money in minor units; `pack_record` with guest PII removed (kept in `guest_pii` for exact rehydration) |
| `conversations`, `conversation_turns` | contract ids `cnv_<uuid hex>` / `trn_<uuid hex>`; turns follow the ConversationTurn shape (speaker, revision, final, observed/accepted) so W4 live turns fit the same table (D-003) |
| `contacts`, `property_contacts` | people.json + 3 external building managements from `pointOfContacts` + "Malermeister Kunz" (only in a work order) = 37. Each has `capabilities`, parsed `schedule_windows`, `reliability` (jobs assigned/finished/on the scheduled day) and `channels` (PII, not indexed) |
| `work_orders`, `work_order_assignees` | cleaning + repair, `work_state` done / scheduled / unscheduled |
| `devices` | smart locks / pinpads, served units, **no code column** |
| `knowledge_articles`, `knowledge_revisions`, `knowledge_links` | versioned, `effective_from/until`, `ai_eligible`, `visibility`, `freshness_state` (current / stale_suspected / superseded) + reason |
| `emails` | resolved property / building / unit |
| `eval_situations` | the 14 situations (E-001 fixtures; never used as evidence) |
| `sources`, `evidence`, `evidence_links` | sources hold prebuilt redacted viewer content plus redaction paths; evidence holds per-span rows with visibility, `ai_eligible`, freshness, `verified_outcome`, `authority`, `reservation_id`, `unit_ids`, `anchor_ids` (GIN) and FTS |
| `historical_resolutions`, `feedback` | D-006 / D-015 |
| `access_secrets` | the vault, see below. No FTS, never joined by retrieval |
| `access_secret_reads` | append-only audit of every plaintext read (trigger blocks UPDATE/DELETE/TRUNCATE) |

**Vault (SEC-005)**, in `apps/api/src/db/access-secrets.ts` and migration 0005:

- Values are AES-256-GCM encrypted. The key comes from env `ACCESS_SECRETS_KEY` (base64 of 32 bytes); enc and mac
  keys are derived with HKDF.
- The IV is an HMAC of (id, value), so re-imports are byte-identical and never reuse an IV. The secret id is the
  GCM associated data. `value_fingerprint` is a keyed HMAC blind index.
- Migration 0005 lets `arbio_app` SELECT every `access_secrets` column except `value_ciphertext`. The only path to
  a ciphertext is the `SECURITY DEFINER` function `reveal_access_secret(tenant, id, actor, purpose, correlation)`,
  which writes an `access_secret_reads` row in the same call.
- `revealAccessSecret(s)` in TS is the only plaintext reader. It allows:
  - a guest of the secret's own reservation with `guest:access:reveal`;
  - a non-guest holding `guest:access:reveal`;
  - a `system` actor.

  Everyone else gets `AccessSecretDenied`.
- Grants are tested under `SET ROLE arbio_app`: the ciphertext column and `SELECT *` give permission denied,
  while metadata reads and the function work.

## 2. Importer (`apps/api/src/data/import/`)

`pnpm --filter @arbio-station/api import:pack` (`cli.ts`):

- Env: `DATABASE_URL` (owner role) or `PGLITE_DIR`, `ACCESS_SECRETS_KEY`, optional `ARBIO_DATA_DIR`.
- It runs the migrations, imports the pack and prints the JSON report. No secret is ever printed.

Flow (`importer.ts`):

1. `loadArbioPack` (the tickets Zod `PACK_FILES`).
2. Reference checks: links to missing records are dropped with a warning (there are none today).
3. `scrubPack` (`secrets.ts`).
4. `transformPack` (`transform.ts`).
5. `buildEvidence` (`evidence-builder.ts`).
6. One transaction of upserts (`write.ts`). Each upsert inserts new rows, updates only rows whose content hash
   changed, and reports inserted / updated / unchanged plus a checksum read back from the DB (sorted in JS, so it
   does not depend on collation).

**Real run** (CLI, persistent PGlite, random key):

- Run 1: `changed: true`. Run 2: `changed: false`, 0 inserted or updated, all checksums identical.
- Rows:

  | Table | Rows | Table | Rows |
  |---|---|---|---|
  | properties | 11 | work_orders | 99 |
  | units | 10 | devices | 11 |
  | unit_equipment | 40 | knowledge | 18 |
  | reservations | 95 | knowledge_links | 20 |
  | guests | 94 | emails | 5 |
  | conversations | 39 | situations | 14 |
  | turns | 155 | access_secrets | 93 |
  | contacts | 37 | sources | 335 |
  | | | evidence | 553 |
  | | | historical_resolutions | 10 |

- Secrets vaulted: 81 structured (70 access codes, 10 wifi passwords, 1 `defaultCode`) and 12 found in free text.
  By kind: access_code 73, wifi 11, keybox 4, locker 3, door 2. 138 placeholders were written.
- S5 gave 49 equipment items / 161 messages / 21 links. The raw files actually hold **40 / 155 / 20**; the tests
  assert the real numbers.

**Scrubbing** (`scrub.ts`, pure):

- Structured fields are replaced by placeholders: `accessCodes[].code`, `checkInSteps[].lock.defaultCode`,
  `profile.wifiDetails.password`.
- Free-text detection (`detectSecretsInText`):
  - A code keyword (`code`, `Türcode`, `PIN`, …) followed by a 4–8 digit token within 4 words in the same sentence.
  - Dates, times, decimals, `10/2026`, years after "since/seit/in", years after a month name, and post / zip /
    error codes are rejected. Postal codes (10437, 12047) and years survive.
  - `Wifi: <ssid> / <pw>` and `Passwort: <pw>`.
  - The kind is read from context: keybox / locker / door / wifi / access.
  - Validity is parsed from text: "ab dem 01.12.2026, 00:00 Uhr" → `valid_from` 2026-11-30T23:00Z, and
    "Code November 2026:" → month window.
- Every known value is then replaced in **every string of every record** on token boundaries (`SecretDictionary`),
  choosing the vault row with the same reservation / unit scope. So a PIN a guest repeats without context is
  still caught.
- Placeholder: `⟦secret:<kind>:<sec_32hex>⟧`. A trailing `#` stays outside, so rehydration is exact.
- Ids: `sec_` + sha256(tenant | identity). Identity is `access_code:slc-…`, `default_code:cis-…`,
  `wifi_password:unt-…`, or `detected:<keyed fingerprint>` (not brute-forceable).
- The S02 trap is preserved: the unit note code and the knowledge code are two different vault rows with
  different ids.

**Other transform decisions**:

- **Knowledge visibility**: guest only for `guest-faq`, `house-manual`, `house-rules` or `local` tags with
  `aiEligible` and no `internal`, `owner`, `technical`, `history` or `access` tag; staff otherwise.
- **Freshness rule (D-012)**, data-driven rather than a hand list: a wifi article that does not mention its unit's
  current SSID is `stale_suspected`, valid until the latest router/wifi work order. `kne-4ce8284acf81` gets
  `effective_until 2026-11-15T14:30Z`.
- **E-mail resolution**: normalised street match ("Str."/"Straße"), building designator (Vorderhaus/HH), "Top N" /
  unit name, and a fallback via the sender's property links. 9acba215 → `bld-c4dd6b9eba2c`.
- **Historical resolutions**: seeded from the 10 finished repairs / extra cleanings, with category by keyword.
  Verified = provider confirmation (the job was closed). "Part ordered / out of order" jobs (31730940) are
  `not_resolved` and not verified.
- **Source authority**: 0.5 for automated check-in templates, 0.8 for Auto-reply, 0.7 for departure cleans.

## 3. SQL `ArbioDataSource` (`context/sql-data-source.ts`)

The port in `packages/tickets/src/data/source.ts` is **synchronous**. So
`loadSqlArbioDataSource(db, { tenantId, config?, reveal? })` loads one tenant's records from the new tables
(`pack_record` columns ordered by `ordinal`, guest PII re-merged, turns grouped by conversation, access codes from
`access_secrets.pack_record`). It then serves them through the core's own `createArbioDataSource`, so hierarchy,
house-rule and check-in-step inheritance are identical.

- **Default**: every secret is a placeholder. The test asserts no raw access code appears anywhere.
- **`reveal: { cipher, ctx, purpose }`**: legacy-compat mode for today's `station.ts` backup-code flow (and
  `backupKeyBoxCodes`, which parses codes out of notes). Plaintext comes through the audited reader, one
  `access_secret_reads` row per secret.
- **Equivalence**: in this mode the test shows `snapshotOf(sql)` deep-equals `snapshotOf(json)` over every port
  method, for every unit, reservation, building, lock and team.

## 4. Context service (`apps/api/src/context/`, public `index.ts`)

`createContextService({ db, now?, caseAnchors? })` provides:

- `retrieve(ctx, RetrievalQuery) → RetrievalHit[]`. Each hit is `{ item: EvidenceItem, evidence: Evidence,
  signals }`; it is meant for the context assembler / planner.
- `rankEvidence(ctx, { caseId } | { query }, { cursor, limit }, { kinds?, q? }) → Page<EvidenceItem>`.
  Case anchors come from an injected `CaseAnchorResolver`. The default `legacyTicketTreeAnchors` reads
  `ticket_tree.snapshot.refs`. Evidence linked to the case through `evidence_links` is pinned first, with its link
  reason.
- `getSource(ctx, sourceId) → EvidenceSource`: the original record with provenance and redaction paths, plus
  `linkedCaseIds`. A source the actor may not see returns `not_found`, the same as a missing one (no existence
  oracle).
- `linkEvidence(ctx, input) → EvidenceLink`, idempotent per (evidence, target, relation).
- Errors are `EvidenceServiceError` with `type` taken from the contract's `ERROR_TYPES`.

**Ranking** (documented at the top of `service.ts`):

`score = (relational + w·text + recency + verified + pinned) · authority · freshness`

- **relational**: the strongest matched anchor tier counts fully, the other matched tiers add 0.1×.
  - Tiers: reservation .35, unit/device/equipment .25, guest .20, building .15, property .10, vendor .10, city .03.
  - Query anchors expand reservation→unit→building→property→city and device→served units.
  - With a text query, related records that match no term are damped ×0.6.
- **text**: `ts_rank_cd` normalised, OR of the query terms, plus a small EN↔DE glossary ("heating"→"Heizung",
  "hot water"→"Warmwasser").
  - Words of the anchored unit's own name are dropped (otherwise "not working" matches "Kanalblick Work and Stay").
  - `w` is 0.8, or 0.4 for text matches unrelated to the anchors.
- **recency**: 0.25·e^(−|age|/30d); 0 for undated records.
- **verified**: +0.1.
- **pinned**: +1.0.
- **freshness**: ×0.5 for stale records, which also get "possibly outdated" in the reason; superseded records are
  excluded.
- At most 2 evidence rows per source per page.

**Visibility before return (D-011)** is applied in SQL in `audience.ts`:

- A guest sees only `guest` evidence whose every `anchor_id` lies inside their own chain
  (`anchor_ids <@ [rsv, gst, unt, bld, prp, cty]`), plus the reservation and unit checks. This closed a real leak
  found during testing: a sibling building's check-in steps shared the guest's city anchor.
- Non-guests need `evidence:read`. `restricted` also needs `evidence:read_restricted`.
- The agent receives only `ai_eligible` evidence.

## 5. History service (`apps/api/src/history/`)

`createHistoryService({ db, now?, newFeedbackId?, caseAnchors? })`:

- `searchResolutions(ctx, { q, similarToCaseId, category, unitId, buildingId, propertyId, deviceId, cursor, limit })
  → Page<HistoricalResolutionHit>`. Ranked by same unit/building/property, text, verified, outcome and recency.
- `searchConversations(ctx, { q, reservationId, unitId, propertyId, guestId, … }) → Page<HistoricalConversationHit>`.
  Each conversation is ranked by its best-matching turn; text is scrubbed.
- `recordResolution(ctx, { resolution: Resolution, signature, scope, attemptedActions })` needs `cases:resolve`.
  - Idempotent per resolution id.
  - Verified = verdict resolved and method ≠ `human_override`.
  - It is indexed as evidence.
- `recordFeedback(ctx, CreateFeedbackRequest) → Feedback` needs `feedback:write`; it is indexed as evidence.
- `listFeedback(ctx, { caseId, runId })`.
- All of these are staff only; guests get `forbidden`.
- The tests prove that `recordFeedback` changes only `feedback`, `sources` and `evidence` (`events` stays 0), and
  `recordResolution` only `historical_resolutions`, `sources` and `evidence` (A-023).

## 6. Tests (`apps/api/test/evidence/`, 50 tests, all green)

- **`scrub.test.ts` (25)**:
  - every S5 secret shape, with invented values: unit note keybox, knowledge keybox, monthly building code,
    stale wifi "Passwort:", personal PIN, building keypad, bike-room keybox, wifi pair, Trafik pickup code,
    December e-mail code;
  - validity parsing;
  - 10 non-secrets (addresses / zip, dates, `Bj. 2009`, `4.380,00`, F.28, postcode, speed test, "since 2024");
  - dictionary boundary, scope-preference and placeholder-protection cases.
- **`import.test.ts` (7)**:
  - tenant id, exact row counts, idempotent re-run with identical checksums;
  - **scan of every column of every public table** (text, jsonb, tsvector; about 300+ columns; only the vault
    ciphertext and fingerprint are excluded) against all raw secret values. The values are gathered independently
    of the scrubber: structured fields plus a naive regex. A positive control proves the scan does find them in
    the raw pack;
  - S5 locations become typed placeholders while zip codes and dates survive;
  - vault roundtrip, permission refusals, audit rows with no value in them, append-only audit;
  - role grants.
- **`sql-data-source.test.ts` (3)**: exact equivalence with the JSON pack (reveal mode); placeholders by default;
  unknown tenant.
- **`context.test.ts` (10)**: golden retrieval:

  | Situation | What must come back |
  |---|---|
  | S02 | device `sml-a8eb8ee4c426`, verified past battery fix `hr-wo-31917320`, job 31917320, `kne-c0ef2ad3446e`, unit notes in the top 10; Daniel's thread in the top 25 |
  | S01 | F.28 jobs 31360996 / 31370298 in the top 10, their fix in the top 5, `kne-0c2424dac83b`, conversation `fe0122b6`, German Gastherme quote 521d6787 in the top 20 |
  | S04 | unread HV notice `9acba215` resolved to `bld-c4dd6b9eba2c`, top 12 with "same building"; building notes and `kne-354d3eb61abf` in the top 20 |
  | S09 | router fix in the top 3; stale `kne-4ce8284acf81` returned, flagged, ranked below job 31906841 |

  The other context tests cover:
  - guest audience never gets staff evidence or other stays, even with foreign anchors; `getSource` of staff or
    other-guest sources gives `not_found`;
  - no raw code in any excerpt;
  - the agent never sees `ai_eligible=false`;
  - restricted needs scope; no `evidence:read` → error;
  - `getSource` provenance and redactions;
  - `rankEvidence` paging, pinned link, kind filter, `linkedCaseIds`, `cursor_invalid`.

  Every output is parsed with the contract Zod schemas (`EvidenceItem`, `Evidence`, `EvidenceSource`,
  `EvidenceLink`, `HistoricalResolutionHit`, `HistoricalConversationHit`, `Feedback`).
- **`history.test.ts` (5)**: see §5.

## Contract changes

- `packages/contracts/src/entities/evidence.ts`: `SourceTypeSchema` gains `'device'`, used for smart-lock / device
  sources. This is a one-line additive change. `docs/api/openapi.yaml` was regenerated (+1 line) and
  `pnpm --filter @arbio-station/contracts check` passes (47 tests).
- The brief's visibility `guest|staff|internal|restricted` is mapped onto the contract enum instead:
  `guest|staff|restricted|secret`. "Internal" is `staff`, and `secret` is never stored as evidence (it lives only
  in the vault).

## Requests for other owners

1. **Platform / `env.ts`**: add `ACCESS_SECRETS_KEY` (base64, 32 bytes; required in production, distinct from the
   other secrets). Use `accessSecretCipherFromEnv()` / `parseAccessSecretsKey()` from `db/access-secrets.ts`.
   Today only the CLI reads it.
2. **W3 / `packages/tickets`**: please export `ArbioPack` and the record types from the package entry (I derive
   them via `Awaited<ReturnType<typeof loadArbioPack>>`). Please also export `PACK_FILES` (my importer duplicates
   the file-name list).
3. **W3 / station**: to switch Station to SQL, use `loadSqlArbioDataSource(db, { tenantId, reveal: { cipher,
   ctx: system('importer'|'job_runner'), purpose } })` until the backup-code flow uses `revealAccessSecret` per
   request. In the longer term, `backupKeyBoxCodes` / `findBackupCodeConflict` can compare placeholder ids
   (different vault ids = conflicting codes) instead of plaintext.
4. **Cases module (W3)**: provide a real `CaseAnchorResolver` (tenant-scoped case refs + problem text, devices,
   equipment). The default reads the legacy `ticket_tree`, which has no `tenant_id`.
5. **Route wiring after the Express port**:

   | Operation | Service call |
   |---|---|
   | `getSource` | `svc.getSource` |
   | `listCaseEvidence` | `svc.rankEvidence(ctx, {caseId}, {cursor, limit}, {kinds, q})` |
   | `searchHistoricalResolutions` / `searchHistoricalConversations` / `createFeedback` / `listFeedback` | history service, one-to-one |

   `EvidenceServiceError.type` maps directly to problem+json.
6. **W4 voice / conversations**: live turns should be written into `conversation_turns`, which has the same shape
   as the contract `ConversationTurn` (revision in the PK). Add a source + evidence per turn so they become
   retrievable.

## Known gaps / honest notes

- **Pre-existing flaky test**: `test/review-fixes.test.ts › S02 23:47 Daniel's lockout` sits at the 20 s
  per-test limit on this machine. It failed my first commit attempt and also fails on the untouched baseline when
  my changes are stashed (34 s). The second attempt passed. Not mine to change; it needs a timeout bump or a
  speed-up by its owner.
- **Data-source port**: the SQL `ArbioDataSource` is a load-once snapshot because the port is synchronous. It is
  not live-updating.
- **Importer**: it never deletes rows that disappear from the pack. A tombstone / superseded pass is a follow-up.
  It must run as the schema owner; `arbio_app` has no write grant on `access_secrets`.
- **PII**:
  - `reservations.guest_pii` duplicates the guest PII per reservation, for exact rehydration. GDPR erasure (D-017)
    must clear `guests`, `reservations.guest_pii`, conversation `pack_record` (recipient e-mail) and turn text.
  - Reservation evidence includes guest notes, e.g. a child's age or health hints. It is staff-only, but should be
    reviewed under SEC-004.
- **Ranking**:
  - Weights are hand-tuned on S01 / S02 / S04 / S09; the exact ranks are in the tests.
  - There is no pgvector (D-009). Cross-language recall rests on a 25-entry EN↔DE glossary, so Italian/French
    queries only match exact tokens.
  - The guest audience is conservative: a guest FAQ linked to two units is invisible to guests of either unit.
- **Policies** (`operational_policies`, D-014) and an `eval_scenarios` rubric table are not built. Situations are
  stored as raw fixtures only.
- **Contacts**: reliability is computed by assignee name. Teams do not aggregate their members' jobs.
  `schedule_windows` parsing is best-effort over free text.
- **Placeholder ids**: `sec_` ids are deterministic per identity. Re-encrypting under a new key changes the
  ciphertext but not the ids. `key_version` is stored, but rotation is not implemented.
