# Brief S5 - Evidence-layer data inventory & schema proposal - files only, no source edits

Worktree: this workspace (detached at origin/integration c3401bf). Do not edit source; only write your report.
NOTE: only read files INSIDE this workspace. The blueprint is copied here as `BLUEPRINT.md` (ignore the
D:\Arbio-Station\orchestration path mentioned in the common section).

## Goal
The synthetic Arbio dataset will become the platform's **evidence layer** (BLUEPRINT.md, checklist
D-001..D-014, E-001). Produce a precise data inventory and a normalized PostgreSQL schema proposal that a
backend agent can implement directly.

## Inputs (all inside this workspace)
- `arbio_data/README.md`, `arbio_data/HOW_WE_WORK.md`, `arbio_data/SITUATIONS.md`
- `arbio_data/data/*.json` (`_meta`, `cleaning_and_repairs`, `conversations`, `emails`, `knowledge`, `people`,
  `properties`, `reservations`, `situations`, `smart_locks`, `units`): sample them; record record counts
  and the full field list with types for every file.
- Existing DB schema: `apps/api/src/db/` and `apps/api/drizzle/` (current Drizzle tables & migrations).
- Existing loader: `packages/tickets/src/data/` (how the JSON is loaded today).

## Report contents (write to AGENT_REPORT.md in this workspace)
1. Inventory table: file | records | entity | key fields | foreign keys (e.g. reservation -> unit -> property) | sensitive fields (PII, access codes - SEC-005).
2. Entity-relationship description (text diagram).
3. Proposed Drizzle-style schema (TypeScript code block) for: tenants, properties, units, guests/people,
   reservations, conversations, messages, contacts/vendors (capabilities, hours, reliability), repairs/work
   orders, devices/smart locks (codes NOT stored in searchable text), knowledge/policies (versioned, effective
   dates), evidence + evidence_links (source_type, source_id, visibility, excerpt offsets), historical_resolutions.
   Every operational row: `tenant_id`, `created_at`, `source_lineage`.
4. Mapping from each JSON file/field to table/column; what the existing Drizzle schema already covers.
5. The 14 situations: list each with id, title, the entities it touches, and the expected correct outcome,
   ready to become eval fixtures (E-001).
6. Full-text search plan: which columns get weighted tsvector + GIN (D-008).
