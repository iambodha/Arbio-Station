# Brief H1 — Handoff kit for the human developer who will build the Customer Support (staff) UI

Worktree: `D:\Arbio-Station\.wt\handoff-staff-ui`, branch `rb/handoff-staff-ui` (from `rebuild`). Commit in small steps.
Do NOT push. Do NOT modify existing staff UI code (`apps/web/src/staff/*`) — the human will strip/replace it himself.
Do NOT touch `packages/contracts`, `docs/api`, `docs/adr`, `apps/api` (another agent, W0, is writing the API contract now).

## Who this is for
A friend of the project owner, a frontend developer, will own the **customer-support / staff workspace UI**. He was not
part of any of the analysis. Give him (and the AI coding agent he will likely use) everything needed to start today,
in the repo. The owner's UX direction, verbatim intent:
> Strip what we have. A simple **sheet** (spreadsheet-style table) with filters and search. Tap a row → a
> **3-panel layout** (LEFT evidence/history · MIDDLE live case · RIGHT AI copilot).
The product is no longer "a ticketing tool": it is an **AI-native hospitality operations workspace** where the AI
investigates, proposes and executes, and the support employee SUPERVISES — approves, corrects, takes over. The goal is
to take as much load off support staff as possible.

## Read (inputs)
- `D:\Arbio-Station\orchestration\blueprint.md` — sections "Target operating model", "Required workflow contracts",
  checklist rows S-001..S-017, A-019, A-020, D-005, D-013, O-003; competitor patterns (Pylon right-panel assistant,
  Resolve Workbench, Linear delegation, Plain "investigation already done").
- `D:\Arbio-Station\orchestration\reports\S3-web.md` — current staff UI inventory, defects, reusable pieces,
  recommended frontend structure (use its `staff/operations`, `staff/case-workspace/{evidence,timeline,copilot}` layout).
- `D:\Arbio-Station\orchestration\reports\S1-core.md` — current API routes & domain model (what exists today).
- `D:\Arbio-Station\orchestration\reports\S2-voice.md` — conversation/turn/event contract (voice transcripts show in MIDDLE).
- `D:\Arbio-Station\orchestration\reports\S6-arbio-stack.md` — Arbio's stack (React + TypeScript, Zod, REST camelCase,
  `{data, meta}` envelopes, cursor pagination). Use those conventions.
- `D:\Arbio-Station\orchestration\ARCHITECTURE_PLAN.md` — four layers, one API, conventions.
- **Draft API contract, in progress** in `D:\Arbio-Station\.wt\w0-contracts\` (`packages/contracts/src/**`, and
  `docs/api/openapi.yaml` if it exists by the time you read). Read whatever exists; where it is missing, derive shapes from
  the reports and mark them `DRAFT — confirm against docs/api/openapi.yaml`.
- Existing code to understand (read-only): `apps/web/src/staff/*`, `apps/web/src/ui/*`, `apps/web/src/styles/*`,
  `packages/api-client/src/*`, `apps/web/package.json`.

## Deliverables
1. **`docs/handoff/staff-workspace/README.md`** — the master context document. Sections:
   1. What we're building & why (product framing, the support employee's job before/after, success metrics:
      human-touch rate, time to first meaningful action, false-resolution rate — from blueprint metrics).
   2. The four layers in one diagram, and exactly where the staff UI sits (it is a client of the one API; it never
      plans, never holds business rules; copilot = same central agent as voice).
   3. Core concepts glossary: tenant, reservation, property/building/unit, conversation/turn, **problem vs case vs incident**,
      action lifecycle (proposed → authorized → executing → confirmed/failed/unknown), approval card, evidence + provenance,
      agent run, AI state, needs_human reasons, simulation vs sandbox vs live (must be visible in UI), case state machine
      `new → investigating → executing → waiting → needs_human → verifying → resolved/failed/cancelled`.
   4. **Screen spec — Operations Sheet**: virtualized table (1,000+ rows), columns (case/problem, property, guest/stay,
      priority, AI state, next action, waiting on, SLA/due, assignee, confidence, channel, updated), sorting, search,
      filters + saved views (`Needs me`, `AI managing`, `Waiting`, `SLA risk`, by property/building/team/type), URL-encoded
      filter state, keyboard nav, row → workspace preserving scroll/selection, live updates via SSE with a "stale/reconnecting"
      indicator, empty/loading/error states.
   5. **Screen spec — Case Workspace (3 panels)**: LEFT ranked evidence (history conversations, past repairs, contacts,
      incidents, verified resolutions, policies, knowledge; each with relevance reason, score, source type, open-original
      viewer). MIDDLE: AI case brief, live conversation/transcript (voice + text, original + translation), timeline of all
      events, current plan, pending actions + approval cards (approve / edit / reject / take over), receipts, reservation &
      property context header. RIGHT copilot: case-bound chat with the central agent, streaming tool progress
      ("searching history…", "contacting vendor…"), evidence citations that link into LEFT, suggested commands
      (investigate, compare options, draft guest reply, retry vendor, schedule follow-up, escalate), "Correct Station" feedback.
      Include ASCII wireframes for both screens and the responsive/tablet fallback.
   6. **Data contracts the UI consumes** (DRAFT until W0 lands): TypeScript types for OperationsRow, CaseWorkspace,
      TimelineEvent, EvidenceSource, ApprovalCard, ActionView, AgentRunView, CopilotMessage, SavedView, Page<T>
      `{data, meta:{nextCursor}}`, Problem (+json error); and the endpoint list (method + path + purpose) for: list cases
      (filters/sort/cursor), get workspace, case events SSE, evidence list + `GET /v1/sources/:id`, approvals
      approve/modify/reject/take-over, case commands (claim/release/handover/escalate/confirm-fix/notes),
      copilot messages (POST + SSE), feedback, saved views, me/auth (Better Auth email+password + mandatory TOTP — exists today).
   7. Interaction rules: optimistic UI only for local view state, never for actions (actions wait for server events);
      every consequential action is one click from its evidence; bulk approve only for homogeneous low-risk; idempotency key
      per mutation; show simulated adapters with a badge; never render access codes; guest PII minimal.
   8. Current staff UI: what exists (Inbox cards, TicketTree, Buildings, DemoBar, login/TOTP), what to strip, what to reuse
      (from S3 "Reusable components" table), known defects to avoid repeating (S3 S-* rows).
   9. Design language: existing Ark tokens/fonts/theme in `apps/web/src/styles` + `ui/`; staff app should be dense,
      wide (no 760px column), calm; accessibility (WCAG-oriented focus/labels/contrast/reduced motion).
   10. How to run locally today (ports, `pnpm dev`, `.env` from `.env.example`, demo login via `pnpm demo:login`, `DEMO_MODE`),
       and how to develop against mocks until endpoints are implemented (fixtures below).
   11. Working agreement: which folders he owns (`apps/web/src/staff/**`), what NOT to touch, how API gaps are requested
       (write them in `docs/handoff/staff-workspace/API_REQUESTS.md`), branch/PR flow (branch from `rebuild`, PR into `rebuild`).
   12. Acceptance checklist = blueprint S-001..S-017 rewritten as testable UI criteria.
   13. Open questions.
2. **`docs/handoff/staff-workspace/API_REQUESTS.md`** — empty template table (endpoint | why | requested by | status).
3. **`docs/handoff/staff-workspace/AGENT_CONTEXT.md`** — a compact (≤ 2 pages) prompt-ready context file he can paste into
   his own AI coding agent: rules, folder ownership, contracts location, conventions, do/don't.
4. **Scaffold (the "big empty file" he asked for)** under `apps/web/src/staff/workspace-next/` — NOT wired into the router
   (he decides when to switch), compiles with the web typecheck:
   - `types.ts` (the DRAFT UI types above, with a header comment pointing to `@arbio-station/contracts` as the future source),
   - `fixtures/` realistic mock data built from the synthetic dataset scenarios (S01–S14 titles/situations from
     `arbio_data/SITUATIONS.md`; NO access codes, NO real-looking secrets, minimal PII): ~40 operations rows, 3 full case
     workspaces (lock battery/access risk, heating failure, cleaning-turnover conflict) with timeline, evidence, approval
     cards and a copilot transcript,
   - `api.ts` — a typed client interface with a mock implementation backed by fixtures (same method names as the endpoint list),
   - empty component files with typed props + TODO checklists: `OperationsSheet.tsx`, `SheetFilters.tsx`, `SavedViews.tsx`,
     `CaseWorkspace.tsx`, `evidence/EvidencePanel.tsx`, `evidence/SourceViewer.tsx`, `timeline/CaseBrief.tsx`,
     `timeline/Timeline.tsx`, `timeline/ApprovalCard.tsx`, `copilot/CopilotPanel.tsx`, each rendering a minimal placeholder.
   - `pnpm --filter @arbio-station/web typecheck` and `test` must stay green.

## Report → `D:\Arbio-Station\orchestration\reports\H1-staff-ui-handoff.md`
Files created, which shapes are DRAFT vs taken from W0, commands + results.
