# Staff Workspace (Operations Sheet + Case Workspace): Design

Date: 2026-11-28 · Branch: `staff-workspace` (from `origin/rebuild`) · Status: draft for approval

## Intent

Replace the current staff UI (Inbox decision cards, TicketTree, Buildings) with an **AI-native operations workspace**.
The AI investigates, proposes and executes; the support employee **supervises** (approves, corrects, takes over).
Goal: take as much load off support staff as possible. Success = fewer human touches per case, faster time to first
meaningful action, no false resolutions (from blueprint metrics).

Owner's UX direction: strip what exists → a simple spreadsheet-style **sheet** with filters and search → tap a row →
**3-panel workspace** (LEFT evidence · MIDDLE live case · RIGHT AI copilot).

Sources: `H1-staff-ui-handoff.md` (brief), `deep-research-report.md` (blueprint, rows S-001..S-017, A-019, A-020).

## This session's scope: UI on mocks, wiring later

Build the complete UI against a typed mock client. Wiring to the real API is a follow-up session.

### Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | Real API where it exists (`/queue`, `/tickets/:id`, `/audit`, `/decisions`, commands); mocks for evidence/copilot/transcript | Usable sooner, but mixes two data sources while W0 contract is still moving |
| **B (chosen)** | **All UI on fixtures behind one typed client interface** | Fastest, demo-able, no backend blockers; nothing end-to-end until wired |
| C | Wait for W0 contract | Cleanest, but blocked today |

Chosen by owner: B. The mock client has the same method names/shapes as the future API, so wiring = swap one
implementation.

## Goals

1. **Operations Sheet** at `/staff`:
   - Columns: case/problem, property, guest (initials only), priority, AI state, next action, waiting on, SLA/due,
     assignee, confidence, channel, updated.
   - Search (free text over case/property/guest/next action), filters (property, priority, AI state, assignee),
     preset views: `Needs me`, `AI managing`, `Waiting`, `SLA risk`, `All`.
   - Click-to-sort columns. All filter/sort/search state in URL query params (shareable).
   - Keyboard: `j`/`k` or arrows move selection, `Enter` opens, `/` focuses search.
   - Responsive at 1,000+ rows.
   - "Live" indicator (mock: always connected; state shape supports `live | reconnecting | stale`).
   - Empty / loading / error states.
   - `SIMULATED` badge wherever data/actions come from simulation adapters.
2. **Case Workspace** at `/staff/cases/:caseId`:
   - Header: back, title, property, priority, case state, AI state, reservation/stay context, Claim / Release / Escalate.
   - LEFT Evidence: ranked cards (source type, title, excerpt, relevance reason, score, timestamp) → click opens
     source viewer (drawer/modal with original record + provenance). Cards have stable ids `E1..En`.
   - MIDDLE Case: AI case brief, current plan, pending **approval cards** (action, impact, evidence refs, policy
     reason, alternatives, cost, risk, expiry; buttons Approve / Edit / Reject / Take over), conversation/transcript
     (voice + text, channel and speaker labelled), timeline of events (state changes, tool requests, receipts,
     approvals) in chronological order.
   - RIGHT Copilot: case-bound chat; agent messages show streamed tool-progress steps ("searching history…");
     citations `[E2]` scroll to + highlight the LEFT card; suggested command chips (Investigate, Compare options,
     Draft guest reply, Retry vendor, Schedule follow-up, Escalate); "Correct Station" opens a small structured form
     (what was wrong, what should happen, why).
   - `Esc` / Back returns to the sheet with filters, scroll position and selected row preserved.
   - Tablet/narrow (< 1100px): panels become tabs `Evidence | Case | Copilot`; approval actions and chat stay usable.
3. Case state machine shown as-is: `new → investigating → executing → waiting → needs_human → verifying →
   resolved / failed / cancelled`. Action lifecycle: `proposed → authorized → executing → confirmed / failed / unknown`.
4. Accessibility basics: real `<table>` semantics, visible focus, labelled controls, contrast via Ark tokens,
   `prefers-reduced-motion` respected.

## Non-goals (v1, can come back)

Bulk approve · command palette · custom saved-view editing (presets only) · translations of transcripts · real-time
backend · Buildings screen · learning/rules admin screen.

## Anti-goals

- **Optimistic success for actions.** Approve/Reject/Take over show "pending…" until the (mock) client resolves; the
  card never flips to "done" locally. Mock simulates latency + occasional failure so this path is real.
- Rendering door/access codes anywhere. Fixtures contain none.
- More than minimal guest PII (initials + reservation ref only in sheet; first name allowed in workspace).
- Business rules in the UI (no deciding what's allowed; the mock/API says).
- A narrow 760px column. Staff app is wide and dense.

## Constraints

- Stack already in `apps/web`: React 19, react-router 8, Tailwind 4, Zod, lucide-react, Vitest. **No new deps.**
- Reuse Ark tokens/fonts (`apps/web/src/styles/ark.css`) and `apps/web/src/ui/*` (Button, StatusDot, Loading,
  EmptyState, ErrorState, Divider, Sheet, DemoTag where they fit).
- Keep staff auth gate (`StaffApp.tsx`: login, TOTP, MFA setup). For mock mode, see decision below.
- `pnpm --filter @arbio-station/web typecheck` and `test` stay green.
- Don't touch `packages/contracts`, `docs/api`, `docs/adr`, `apps/api` (W0 owns).
- Conventions to match future API: camelCase, `{ data, meta: { nextCursor } }` envelope, Problem+json errors.

## Decided structure

```
apps/web/src/staff/
  StaffApp.tsx            (kept: auth gate + frame; mock session when mock mode)
  types.ts                DRAFT UI types (header: future source = @arbio-station/contracts)
  client.ts               StaffWorkspaceClient interface + getClient() (mock now, http later)
  mock/
    client.ts             mock impl: latency, failure injection, in-memory mutations, emits events
    fixtures.ts           ~40 operations rows + 3 full workspaces
  operations/
    OperationsSheet.tsx   table, sorting, keyboard nav, row → workspace
    SheetToolbar.tsx      search, filters, preset views, live indicator
    useSheetQuery.ts      URL <-> filter/sort state; pure filter/sort fn (tested)
  case-workspace/
    CaseWorkspace.tsx     header + 3-panel / tabs layout
    evidence/EvidencePanel.tsx, evidence/SourceViewer.tsx
    timeline/CaseBrief.tsx, timeline/ApprovalCard.tsx, timeline/Timeline.tsx, timeline/Transcript.tsx
    copilot/CopilotPanel.tsx, copilot/CorrectStation.tsx
```

Delete: `Inbox.tsx`, `TicketTree.tsx`, `Buildings.tsx`, and staff-only helpers in `staff/api.ts` they used (keep what
StaffApp's login flow needs). Routes in `App.tsx`: `/staff` (sheet), `/staff/cases/:caseId` (workspace).

### Mock mode (my call)

`VITE_STAFF_MOCK=1` → `getClient()` returns the mock and `StaffApp` skips `me()`, using a fixed mock actor
(support role) with a visible `MOCK DATA` tag in the frame. Unset → real auth gate as today (workspace screens will
then fail until wired; acceptable for this session).

### Definitions (my calls, from builder check)

The source docs (`H1-staff-ui-handoff.md`, `deep-research-report.md`) are not in the repo; everything the UI needs from
them is inlined in this doc.

- **`AiState`**: `investigating | acting | waiting_external | needs_human | verifying | paused | done`.
  `paused` = a human took over. `needsHumanReason` (when `needs_human`): `low_confidence | policy | security | safety |
  repeated_failure | conflicting_evidence | guest_request | provider_outage`.
- **`waitingOn`**: `guest | vendor | staff | system | null`.
- **Preset views** (pure predicates over `OperationsRow`, `me` = current actor):
  - `Needs me`: `aiState === 'needs_human'` or `pendingApprovals > 0`, and `assignee` is `me` or unassigned.
  - `AI managing`: `aiState` in `investigating | acting | verifying` and `pendingApprovals === 0`.
  - `Waiting`: `aiState === 'waiting_external'`.
  - `SLA risk`: `dueAt` within 30 min or past, and case not terminal.
  - `All`: no predicate. Terminal cases (`resolved/failed/cancelled`) are hidden unless the state filter asks for them.
- **Filtering/paging**: `listCases(query)` takes `{ view, search, filters, sort, cursor }`. The **mock client** does
  the filtering/sorting with a pure `applyQuery(rows, query, me)` in `operations/query.ts` (tested). `useSheetQuery`
  only maps URL ↔ query. On wiring, the server takes over `applyQuery`; the hook doesn't change. The mock returns all
  matches in one page (`nextCursor: null`); the sheet still follows `nextCursor` if present.
- **Allowed actions come from data**: `CaseWorkspace.allowedCommands` (`claim | release | escalate | takeOver`) and
  `ApprovalCard.allowedDecisions` (`approve | modify | reject`). UI hides what isn't listed. No role logic in the UI
  (lead and support look the same in v1).
- **Take over**: mock sets `aiState = 'paused'`, assigns `me`, marks open approval cards `superseded`, appends a
  timeline event, and Copilot shows "You're in control; Station is paused on this case" with a *Hand back* chip.
- **Edit (modify)**: each card declares `editableFields: { key, label, kind: 'text' | 'datetime' | 'money' | 'select', options? }[]`
  with current values; Edit renders an inline form from that; `modify(cardId, { values, note })`.
- **Shared workspace state**: one `useWorkspace(caseId)` store per open case, fed by the client's event subscription.
  Approvals, commands and copilot all write through the client; every panel re-renders from the same events, and
  Copilot posts a short system line on each approval outcome.
- **Frame**: the new frame is a slim full-width top bar: brand, `Operations` link, actor, sign out. Lead-only
  `DemoBar` and `GuestLinkTool` move into a `⋯` menu, real-API mode only (hidden in mock mode). Inbox/Buildings
  nav removed.

### Types (DRAFT — confirm against W0 contract)

`OperationsRow`, `CaseWorkspace`, `CaseState`, `AiState`, `TimelineEvent`, `ConversationTurn`, `EvidenceSource`,
`SourceRecord`, `ApprovalCard`, `ActionView` (+ lifecycle), `AgentPlan`, `CopilotMessage` (+ `toolSteps`,
`citations`), `CopilotCommand`, `Feedback`, `SavedView`, `Page<T>`, `Problem`, `RuntimeMode = 'simulation' | 'sandbox' | 'live'`.

### Client interface (mock now)

`listCases(query) → Page<OperationsRow>` · `getWorkspace(id)` · `getSource(id)` · `approve/modify/reject/takeOver(cardId, body)` ·
`claim/release/escalate(caseId)` · `sendCopilot(caseId, text | command) → AsyncIterable<CopilotStreamEvent>` ·
`sendFeedback(caseId, feedback)` · `subscribe(onEvent) → unsubscribe`. Each mutation takes an idempotency key.

### Fixtures

From `arbio_data/SITUATIONS.md` S01–S14 plus synthetic variations → ~40 rows spread across states/priorities/
properties. Three full workspaces: **lock battery / access risk**, **heating failure (S01)**, **cleaning-turnover
conflict**, each with brief, plan, 1–2 approval cards, transcript, 8–15 timeline events, 5–8 evidence items, and a
scripted copilot transcript + canned streamed replies for each command chip.

## Calls left to builder

- Exact column widths, density, colours for state chips (stay within Ark tokens).
- Large list: start with plain `<table>` + CSS `content-visibility: auto` on rows; hand-roll windowing only if
  1,000 rows measurably lag.
- Source viewer as side drawer vs modal.
- Mock latency/failure numbers.

## Tests (minimal)

- `useSheetQuery` pure filter/sort/URL round-trip.
- Mock client: approve resolves via event, never synchronously; failure path surfaces error.
- One render test: workspace renders three panels from a fixture; citation click focuses evidence card.

## Follow-ups for the wiring session (from final review, deferred)

- `client.ts`: dynamic-import the mock so fixtures don't ship in the prod bundle.
- `useWorkspace`: clear `pending` when the matching server event arrives, not on resolve+refetch.
- `loadAllPages`: add a max-page / repeated-cursor guard.
- Approval `modify`: send datetime edits with offset; send only changed fields; agree idempotency-key semantics when payload changes on retry (also feedback).
- Filter menus: options come from current (filtered) rows; needs facet data from `listCases`.
- Mock `takeOver` leaves `needsHumanReason`; `askCopilot` persists only if consumer drains past `done`.
- Hard-coded relative strings in fixtures ("today 16:00", "Reported 09:11 today") don't follow the time shift.
- Tests: add jsdom/testing-library for `useWorkspace`, keyboard nav, Esc, Edit form, dialogs, Frame mock gate.
- A11y polish: tabs `tabpanel`/`aria-controls`/arrow keys; copilot auto-scroll only when near bottom; `aria-live` noise while streaming.
- Pre-existing: `apps/api/test/review-fixes.test.ts` HookTimeout is flaky under machine load (pre-commit).
