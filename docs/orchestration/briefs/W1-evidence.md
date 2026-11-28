# Brief W1 — Evidence layer: Postgres schema, importer with secret vaulting, context + history services

Worktree `D:\Arbio-Station\.wt\w1-evidence`, branch `rb/w1-evidence`. Owns: `apps/api/src/db/**`, `apps/api/src/store/**`,
`apps/api/drizzle/**`, `apps/api/src/data/import/**`, `apps/api/src/context/` (except routes.ts), `apps/api/src/history/`
(except routes.ts).

## Read
- `D:\Arbio-Station\orchestration\reports\S5-data.md` (THE spec: field catalog, proposed Drizzle schema, JSON→table
  mapping, FTS plan, embedded-secret locations) and `S1-core.md` §2.1/§7/§8/§9.
- Blueprint D-001..D-016, SEC-001, SEC-004, SEC-005, E-001. ADR 0001/0002. Contracts entities `stay`, `conversation`,
  `evidence`, `case`; `RequestContext`, `TenantId`.

## Build
1. **Schema + migration** (Drizzle, next migration number): tenants, properties (city/property/building layers), units,
   guests, reservations, conversations, conversation_turns/messages, contacts/vendors (capabilities, hours, reliability),
   people/staff directory, work_orders (cleaning + repairs), devices (smart locks; NO code column), knowledge_articles
   (versioned, effective dates, `ai_eligible`), emails, sources + evidence + evidence_links (source_type, source_id,
   visibility `guest|staff|internal|restricted`, excerpt offsets, score), historical_resolutions, feedback, and a
   separate **`access_secrets` vault table** (tenant, kind, scope refs, validity, value stored encrypted at rest with a
   key from env; only a dedicated function reads it; never joined into retrieval). `tenant_id`, `created_at`,
   `source_lineage` on every operational row. Keep the existing event store and its append-only trigger untouched.
2. **Tenant decision**: one tenant `ten_…` minted deterministically from the data pack's `organisationId`; document it.
3. **Importer** `apps/api/src/data/import/` + script `pnpm --filter @arbio-station/api import:pack`: deterministic,
   idempotent (re-run = no changes; report row counts + checksums), Zod-validated input (reuse
   `packages/tickets/src/data/schemas.ts`). **Secret scrubbing**: detect access secrets in ALL free text (S5 lists them:
   automated check-in messages, knowledge bodies, ops email, unit notes, property check-in steps, Wi-Fi passwords,
   `smart_locks.accessCodes`), move values into `access_secrets`, replace in text with a typed placeholder token like
   `⟦secret:door_code:sec_xxx⟧`. Unit-test the scrubber with every S5 example (assert no code survives in any
   searchable column — write a test that scans all text columns of the imported DB for the original values).
4. **SQL `ArbioDataSource`**: implement the read-only port `packages/tickets/src/data/source.ts` on the new tables, so the
   existing Station can switch from the JSON pack (keep the JSON implementation; switching is wired later).
5. **Context service** `apps/api/src/context/service.ts`: `getSource(ctx, sourceId)`, `rankEvidence(ctx, caseId|query)`,
   `retrieve(ctx, query)` — hybrid ranking: relational joins (same guest/reservation/unit/building/device/vendor) +
   Postgres full-text (weighted tsvector + GIN per S5's FTS plan; PGlite supports tsvector) + recency + verified-outcome
   boost; **visibility filtered before return** (D-011) by `ctx.actor` audience; returns contract `EvidenceItem` /
   `EvidenceSource` with relevance reason.
6. **History service** `apps/api/src/history/service.ts`: `searchResolutions`, `searchConversations`,
   `recordResolution`, `recordFeedback` (never touches policy).
7. Golden retrieval tests: for 3–4 situations from S5 §5 (e.g. lock battery S02, heating S01), assert the expected
   linked records come back ranked, and that a guest-audience query never returns staff/internal evidence.

## Report → `reports/W1-evidence.md`
