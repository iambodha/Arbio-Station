# Staff Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the staff Inbox/TicketTree/Buildings UI with an Operations Sheet and a 3-panel Case Workspace, running on a typed mock client.

**Architecture:** One `StaffWorkspaceClient` interface (`staff/client.ts`) with a mock implementation over fixtures. Every screen reads through the client; mutations resolve via client events, never optimistically. Sheet filter/sort is a pure `applyQuery` the mock uses (the server takes it over at wiring time). One `useWorkspace(caseId)` store feeds all three panels.

**Tech Stack:** React 19, react-router 8, Tailwind 4 + Ark CSS tokens, TypeScript, Vitest (node env, no DOM; use `react-dom/server` `renderToString` for render tests).

**Spec:** `docs/superpowers/specs/2026-11-28-staff-workspace-design.md`
**Visual reference (approved):** `docs/superpowers/mockups/staff-workspace.html` — open in a browser; match its layout, density, colours, copy, and interactions.

## Global Constraints

- No new dependencies. Use what's in `apps/web/package.json`.
- Use Ark tokens from `apps/web/src/styles/ark.css` (`var(--ark-…)`, `.ark-t-*` type classes). Support `html[data-theme="dark"]`.
- Staff app is full-width and dense. No 760px column.
- Never render door/access codes. Fixtures contain none. Guest = initials in sheet; first name + last initial in workspace.
- No optimistic action state: a decision/command button shows `pending` until the client's promise resolves *and* the matching event arrives.
- Every mutation passes an idempotency key (`crypto.randomUUID()`).
- No role/business logic in UI: show only `allowedCommands` / `allowedDecisions` from data.
- `SIMULATED` badge on anything with `runtimeMode === 'simulation'`; `MOCK DATA` tag in the frame when mock mode is on.
- Don't touch `packages/contracts`, `docs/api`, `docs/adr`, `apps/api`.
- Gate per task: `pnpm --filter @arbio-station/web typecheck && pnpm --filter @arbio-station/web test` green. Run with Node 24.22.3 (`eval "$(fnm env)" && fnm use`).
- Accessibility: real `<table>`/`<th scope="col">`, `aria-sort` on sorted column, labelled inputs/buttons, visible `:focus-visible`, honour `prefers-reduced-motion`.

## Review Focus

1. **Double-click Approve** → only one decision is sent (button disabled while pending; same idempotency key reused if retried). Test in Task 1 (mock dedupes by key) and Task 3 (button disabled while pending).
2. **Mock failure on a decision** → card returns to actionable state with an inline error; nothing shows as done. Test in Task 1 (`failNext`) and Task 3.
3. **Bad / unknown URL params** (`?view=nope&sort=xyz&pri=P9`) → sheet falls back to defaults without crashing. Test in Task 2 (`parseQuery`).
4. **Unknown caseId** (`/staff/cases/does-not-exist`) → workspace shows a not-found state with a Back link, never another case's data. Test in Task 1 (`getWorkspace` rejects with Problem 404) and Task 3 (render not-found).
5. **Citation to an evidence id that isn't in the list** (`[E9]`) → renders as plain text, not a broken link. Test in Task 1 (`parseCitations`).

---

### Task 1: Types, fixtures, mock client, query, workspace store

**Files:**
- Create: `apps/web/src/staff/types.ts`, `apps/web/src/staff/client.ts`, `apps/web/src/staff/operations/query.ts`, `apps/web/src/staff/mock/fixtures.ts`, `apps/web/src/staff/mock/client.ts`, `apps/web/src/staff/case-workspace/useWorkspace.ts`, `apps/web/src/staff/ui/chips.tsx`, `apps/web/src/staff/case-workspace/focus.ts`, `apps/web/src/staff/case-workspace/evidence/citations.tsx`
- Test: `apps/web/src/staff/operations/query.test.ts`, `apps/web/src/staff/mock/client.test.ts`, `apps/web/src/staff/case-workspace/evidence/citations.test.ts`

**Shared UI pieces (used by Tasks 2–5, built here so those can run in parallel):**
- `staff/ui/chips.tsx`: `PriorityChip({p})`, `AiStateChip({state, reason?})`, `SimBadge({mode})` (renders nothing unless `simulation`/`sandbox`; text `SIMULATED`/`SANDBOX`, dashed border), `SlaCell({dueAt, now})` (`hh:mm` remaining; amber < 2h, red < 45min; overdue `-hh:mm` red; null `—`), `ConfidenceBar({value})`. Styling per mockup.
- `case-workspace/focus.ts`: `focusEvidence(id: string): void` dispatches `window` `CustomEvent('staff:focus-evidence', { detail: id })`; `onFocusEvidence(cb: (id: string) => void): () => void`.
- `case-workspace/evidence/citations.tsx`: `parseCitations(text: string, known: ReadonlySet<string>): Array<{ kind: 'text'; text: string } | { kind: 'cite'; id: string }>` — `[E\d+]` becomes `cite` only if in `known`, else stays literal; adjacent text merged. `CitedText({ text, known })` renders cites as `<button type="button">E2</button>` calling `focusEvidence(id)`.
- Tests for citations: `parseCitations('a [E1] b [E9]', new Set(['E1']))` → `[{kind:'text',text:'a '},{kind:'cite',id:'E1'},{kind:'text',text:' b [E9]'}]`; no citations → one text part; `'[E1][E2]'` both known → two cites.

**Interfaces — Produces** (header comment in `types.ts`: `DRAFT — future source: @arbio-station/contracts; confirm against docs/api/openapi.yaml`):

```ts
export type RuntimeMode = 'simulation' | 'sandbox' | 'live';
export type Priority = 'P1' | 'P2' | 'P3';
export type CaseState = 'new' | 'investigating' | 'executing' | 'waiting' | 'needs_human' | 'verifying' | 'resolved' | 'failed' | 'cancelled';
export const TERMINAL_STATES: readonly CaseState[] = ['resolved', 'failed', 'cancelled'];
export type AiState = 'investigating' | 'acting' | 'waiting_external' | 'needs_human' | 'verifying' | 'paused' | 'done';
export type NeedsHumanReason = 'low_confidence' | 'policy' | 'security' | 'safety' | 'repeated_failure' | 'conflicting_evidence' | 'guest_request' | 'provider_outage';
export type WaitingOn = 'guest' | 'vendor' | 'staff' | 'system' | null;
export type Channel = 'voice' | 'chat' | 'whatsapp' | 'email' | 'phone' | 'iot' | 'system';
export type ActionLifecycle = 'proposed' | 'authorized' | 'executing' | 'confirmed' | 'failed' | 'unknown';
export interface Actor { id: string; name: string; initials: string }

export interface OperationsRow {
  caseId: string; ref: string; title: string; property: string; guestInitials: string | null;
  priority: Priority; caseState: CaseState; aiState: AiState; needsHumanReason: NeedsHumanReason | null;
  nextAction: string; waitingOn: WaitingOn; dueAt: string | null; assignee: Actor | null;
  confidence: number; channel: Channel; updatedAt: string; pendingApprovals: number; runtimeMode: RuntimeMode;
}

export type ViewId = 'needs_me' | 'ai_managing' | 'waiting' | 'sla_risk' | 'all';
export type SortKey = 'priority' | 'dueAt' | 'updatedAt' | 'confidence' | 'property' | 'title';
export interface CaseQuery {
  view: ViewId; search: string; sort: SortKey; dir: 'asc' | 'desc';
  filters: { property: string[]; priority: Priority[]; aiState: AiState[]; assignee: string[] /* actor ids or 'unassigned' */ };
  cursor: string | null;
}
export interface Page<T> { data: T[]; meta: { nextCursor: string | null; total: number; viewCounts: Record<ViewId, number> } }
export interface Problem { type: string; title: string; status: number; detail?: string }

export type EvidenceType = 'telemetry' | 'past_case' | 'conversation' | 'vendor' | 'policy' | 'knowledge' | 'repair' | 'contact';
export interface EvidenceSource { id: string /* 'E1'… */; sourceId: string; type: EvidenceType; title: string; excerpt: string; relevanceReason: string; score: number; recordedAt: string }
export interface SourceRecord { sourceId: string; title: string; origin: string; recordedAt: string; visibility: 'staff' | 'internal'; body: string }

export interface EditableField { key: string; label: string; kind: 'text' | 'datetime' | 'money' | 'select'; value: string; options?: string[] }
export type Decision = 'approve' | 'modify' | 'reject';
export interface ApprovalCard {
  id: string; caseId: string; title: string; policyReason: string; impact: string; cost: string | null; eta: string | null;
  riskIfSkipped: string; evidenceIds: string[]; rationale: string; alternatives: string[]; expiresAt: string | null;
  runtimeMode: RuntimeMode; status: 'open' | 'approved' | 'rejected' | 'superseded' | 'expired';
  allowedDecisions: Decision[]; editableFields: EditableField[]; outcome: string | null; lifecycle: ActionLifecycle;
}
export interface PlanStep { id: string; label: string; status: 'done' | 'current' | 'todo'; at: string | null; note: string | null }
export interface ConversationTurn { id: string; at: string; speaker: 'guest' | 'station' | 'staff'; channel: Channel; text: string; originalText: string | null; language: string | null }
export type TimelineKind = 'state' | 'tool' | 'receipt' | 'approval' | 'message' | 'signal' | 'note';
export interface TimelineEvent { id: string; at: string; kind: TimelineKind; tone: 'neutral' | 'ai' | 'guest' | 'ok' | 'warn' | 'danger'; label: string; actor: string; detail: string | null; turn: ConversationTurn | null }
export type CaseCommand = 'claim' | 'release' | 'escalate' | 'takeOver' | 'handBack';
export interface CaseWorkspace {
  row: OperationsRow; brief: string /* may contain [E1] citations */; briefAt: string; plan: PlanStep[];
  approvals: ApprovalCard[]; timeline: TimelineEvent[]; evidence: EvidenceSource[];
  context: { unit: string; guestName: string; reservationRef: string; stay: string };
  allowedCommands: CaseCommand[]; copilot: CopilotMessage[];
}
export type CopilotCommand = 'investigate' | 'compare_options' | 'draft_guest_reply' | 'retry_vendor' | 'schedule_followup' | 'escalate';
export interface ToolStep { label: string; status: 'running' | 'done' | 'failed' }
export interface CopilotMessage { id: string; role: 'staff' | 'station' | 'system'; text: string; steps: ToolStep[]; draft: string | null; at: string }
export type CopilotStreamEvent = { type: 'step'; step: ToolStep } | { type: 'text'; text: string } | { type: 'draft'; draft: string } | { type: 'done'; message: CopilotMessage };
export interface Feedback { kind: 'wrong_recommendation' | 'missing_evidence' | 'wrong_fact' | 'wrong_tone'; shouldHave: string; why: string; targetId: string | null }
export type WorkspaceEvent = { type: 'case.updated'; caseId: string } | { type: 'rows.changed' };
export type LiveState = 'live' | 'reconnecting' | 'stale';
```

`client.ts`:
```ts
export interface StaffWorkspaceClient {
  me(): Promise<Actor>;
  listCases(q: CaseQuery): Promise<Page<OperationsRow>>;
  getWorkspace(caseId: string): Promise<CaseWorkspace>;          // rejects Problem{status:404} if unknown
  getSource(sourceId: string): Promise<SourceRecord>;
  decide(cardId: string, decision: Decision, body: { values?: Record<string, string>; note?: string }, idempotencyKey: string): Promise<void>;
  command(caseId: string, cmd: CaseCommand, idempotencyKey: string): Promise<void>;
  askCopilot(caseId: string, input: { text: string } | { command: CopilotCommand }): AsyncIterable<CopilotStreamEvent>;
  sendFeedback(caseId: string, f: Feedback, idempotencyKey: string): Promise<void>;
  subscribe(on: (e: WorkspaceEvent) => void, onLive?: (s: LiveState) => void): () => void;
}
export const MOCK_MODE: boolean;               // import.meta.env.VITE_STAFF_MOCK === '1'
export function getClient(): StaffWorkspaceClient;   // mock singleton when MOCK_MODE; else throws Error('Staff workspace API not wired yet')
export function isProblem(e: unknown): e is Problem;
```

`operations/query.ts`:
```ts
export const DEFAULT_QUERY: CaseQuery;   // view 'needs_me', search '', sort 'priority', dir 'asc', empty filters, cursor null
export function matchesView(row: OperationsRow, view: ViewId, me: string, now: Date): boolean;
export function applyQuery(rows: readonly OperationsRow[], q: CaseQuery, me: string, now: Date): OperationsRow[];
export function viewCounts(rows: readonly OperationsRow[], q: CaseQuery, me: string, now: Date): Record<ViewId, number>; // counts ignore q.view, respect search+filters
export function parseQuery(params: URLSearchParams): CaseQuery;   // invalid values → defaults
export function serializeQuery(q: CaseQuery): URLSearchParams;    // omits defaults; keys: view,q,sort,dir,prop,pri,ai,who (multi = comma list)
```
View predicates exactly as spec "Definitions". `priority` asc = P1 first. Ties: `dueAt` asc (null last), then `updatedAt` desc. Search: case-insensitive substring over title, ref, property, nextAction, guestInitials. Terminal case states hidden unless `filters.aiState` includes `'done'`.

`mock/client.ts`: `createMockClient(opts?: { latencyMs?: number; now?: () => Date; failNext?: boolean }): StaffWorkspaceClient & { failNext(): void }`. In-memory copy of fixtures. Mutations: wait `latencyMs` (default 600, tests 0), then mutate state, then emit `case.updated` + `rows.changed`, then resolve. Same idempotency key twice → second call is a no-op resolving the same way. `failNext()` makes the next mutation reject with `Problem{status:503,title:'Simulated provider outage'}` and leave state unchanged. Effects:
- `approve` → card `status:'approved'`, `lifecycle:'executing'`, `outcome:'Authorized by <me.initials> · simulated receipt WO-<n>'`; timeline `approval` + `receipt` events; plan current step → done, next → current; copilot `system` message "You approved · Station is executing"; row `pendingApprovals--`, `aiState:'acting'` if none left.
- `modify` → same as approve with values merged into card `editableFields` and note in timeline.
- `reject` → `status:'rejected'`, copilot system "You rejected · Station is re-planning", `aiState:'investigating'`.
- `takeOver` → `aiState:'paused'`, assignee = me, open cards `superseded`, `allowedCommands` swaps `takeOver`→`handBack`, copilot system "You're in control · Station is paused on this case".
- `handBack` → `aiState:'investigating'`, reverse of above.
- `claim`/`release` → assignee me/null; `escalate` → timeline event, priority `P1`.
- `askCopilot` yields 2 `step` (running→done) events ~400ms apart, then `text`, optional `draft` (for `draft_guest_reply`), then `done`; appends staff + station messages to workspace copilot. Canned replies per command per fixture case; free text gets a generic reply citing the first two evidence ids.
- `subscribe` → `onLive('live')` immediately.

`mock/fixtures.ts`: `export const ME: Actor = { id: 'stf-ys', name: 'You', initials: 'YS' }`, `export const ROWS: OperationsRow[]` (40 rows from S01–S14 titles in `arbio_data/SITUATIONS.md` plus variations; spread across all `AiState`s, priorities, 6 properties; ≥ 7 rows matching `needs_me`, ≥ 3 `sla_risk` relative to `FIXTURE_NOW`), `export const FIXTURE_NOW = new Date('2026-11-28T09:30:00+01:00')`, `export const WORKSPACES: Record<string, CaseWorkspace>` with 3 full cases: `cas-lock-battery` (copy mockup content verbatim), `cas-heating` (S01), `cas-cleaning-conflict`. Each: brief with citations, 5–6 plan steps, 1–2 approval cards, 8–15 timeline events incl. ≥ 2 conversation turns (one voice, one with `originalText` in another language), 5–8 evidence, 2–3 copilot messages. Rows without a full workspace get a generated minimal workspace (brief = nextAction, no approvals, 2 timeline events). `export const SOURCES: Record<string, SourceRecord>` for every evidence `sourceId`. `dueAt` values are relative to `FIXTURE_NOW`; the mock's `now` defaults to real time but shifts fixture times so SLA values stay live (`offset = Date.now() - FIXTURE_NOW`).

`case-workspace/useWorkspace.ts`:
```ts
export function useWorkspace(caseId: string): {
  ws: CaseWorkspace | null; error: Problem | null; live: LiveState;
  pending: ReadonlySet<string>;            // card ids / `cmd:<name>` currently in flight
  actionError: Record<string, string>;     // per card id / `cmd:<name>`
  decide(cardId: string, d: Decision, body?: { values?: Record<string, string>; note?: string }): void;
  command(cmd: CaseCommand): void;
  ask(input: { text: string } | { command: CopilotCommand }): void;
  streaming: CopilotMessage | null;        // in-flight station message, steps updating
};
```
Refetches `getWorkspace` on `case.updated` for this case. `decide`/`command` ignore calls while that key is pending; key cleared after promise settles **and** refetch completes.

- [ ] **Step 1: Write failing tests** `query.test.ts`:
  - `matchesView`: a `needs_human` row assigned to someone else → not `needs_me`; unassigned with `pendingApprovals: 1` and `aiState:'acting'` → `needs_me`; `dueAt` = now+29min → `sla_risk`, now+31min → not; resolved row never `sla_risk`.
  - `applyQuery`: sort priority asc puts P1 before P2, ties by `dueAt` with null last; search `"kanal"` matches property `"Kanalblick 1.2"`; terminal hidden by default.
  - `parseQuery(new URLSearchParams('view=nope&sort=xyz&pri=P9,P1'))` → `view:'needs_me'`, `sort:'priority'`, `filters.priority: ['P1']`.
  - round-trip: `parseQuery(serializeQuery(q))` deep-equals `q` for a non-default q; `serializeQuery(DEFAULT_QUERY).toString() === ''`.
  `mock/client.test.ts` (latencyMs 0, `now` = FIXTURE_NOW):
  - `getWorkspace('does-not-exist')` rejects with `status: 404`.
  - approve open card on `cas-lock-battery` → after resolve, `getWorkspace` card `status:'approved'`, `lifecycle:'executing'`; subscriber got `case.updated` **before** the promise resolved.
  - same idempotency key twice → one `approval` timeline event.
  - `failNext()` then approve → rejects `status: 503`; card still `open`.
  - `takeOver` → `aiState:'paused'`, all cards `superseded`, `allowedCommands` contains `handBack`.
  - `askCopilot({command:'draft_guest_reply'})` yields events ending in `done`, including one `draft`.
  - fixtures: no string in `JSON.stringify(ROWS, WORKSPACES, SOURCES)` matches `/\b(code|pin)\b[^.]{0,20}\d{4,}/i`.
- [ ] **Step 2: Run** `pnpm --filter @arbio-station/web test -- staff/` → FAIL (modules missing).
- [ ] **Step 3: Implement** the files above.
- [ ] **Step 4: Run** typecheck + test → PASS.
- [ ] **Step 5: Commit** `feat(staff): workspace types, mock client, fixtures, query`.

---

Tasks 2–5 depend only on Task 1 and can run **in parallel** (disjoint files). Each must not edit Task 1 files; if an interface is missing, stop and report.

### Task 2: Operations Sheet

**Files:**
- Create: `apps/web/src/staff/operations/OperationsSheet.tsx`, `apps/web/src/staff/operations/SheetToolbar.tsx`, `apps/web/src/staff/operations/useSheetQuery.ts`
- Test: `apps/web/src/staff/operations/OperationsSheet.test.tsx`

**Interfaces:**
- Consumes: Task 1 `getClient`, `CaseQuery`, `parseQuery`, `serializeQuery`, `OperationsRow`, `Page`, `LiveState`, chips.
- Produces: `export default function OperationsSheet(): JSX.Element`; `export function useSheetQuery(): [CaseQuery, (patch: Partial<CaseQuery>) => void]` (reads/writes `useSearchParams`, `replace: true`).

Behaviour (match mockup screen 1): view tabs with counts from `meta.viewCounts` (count red when `needs_me`/`sla_risk` > 0); search input (debounce 200ms; `/` focuses); filter menus for property/priority/AI state/assignee built from distinct values in the current data (native `<details>` + checkboxes is fine); sortable `<th>` buttons toggling `dir`, with `aria-sort`; rows `content-visibility:auto`; selection by `j/k/↑/↓`, `Enter` opens `navigate('/staff/cases/'+caseId, { state: { from: location.search, selected: caseId } })`; click row opens. On mount, if `location.state?.selected`, select that row and `scrollIntoView({block:'center'})`. Live indicator from `subscribe` `onLive`; refetch on `rows.changed`. States: loading (`Loading`), error (`ErrorState` with retry), empty ("Nothing here. Station is handling everything in this view." for `needs_me`; generic otherwise). Keyboard shortcuts ignored while focus is in an input.

- [ ] **Step 1: Write failing test** `OperationsSheet.test.tsx` using `renderToString` with `createMemoryRouter`-free approach: export a pure `SheetTable({ rows, selectedId, sort, dir, now, onOpen, onSort })` and test it: renders `<th aria-sort="ascending">` on the sorted column; one `<tr>` per row; selected row has `aria-selected="true"`; a `simulation` row contains `SIMULATED`; a row with `guestInitials: null` renders `—`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** typecheck+test → PASS.
- [ ] **Step 5: Commit** `feat(staff): operations sheet`.

### Task 3: Case Workspace shell + middle panel

**Files:**
- Create: `apps/web/src/staff/case-workspace/CaseWorkspace.tsx`, `apps/web/src/staff/case-workspace/WorkspaceHeader.tsx`, `apps/web/src/staff/case-workspace/timeline/CaseBrief.tsx`, `.../timeline/Plan.tsx`, `.../timeline/ApprovalCard.tsx`, `.../timeline/Timeline.tsx`
- Test: `apps/web/src/staff/case-workspace/CaseWorkspace.test.tsx`

**Interfaces:**
- Consumes: Task 1 `useWorkspace`, types, chips, `focusEvidence`, `CitedText` (use it for brief, card rationale, timeline detail). Left/right panels come in as `ReactNode` props; `CaseWorkspace` passes placeholder `<div>`s until Task 6 plugs in Tasks 4/5.
- Produces:
  - `export default function CaseWorkspace(): JSX.Element` (reads `:caseId`).
  - `export function WorkspaceView(props: { ws: CaseWorkspace; pending: ReadonlySet<string>; actionError: Record<string, string>; onDecide(cardId: string, d: Decision, body?: { values?: Record<string, string>; note?: string }): void; onCommand(cmd: CaseCommand): void; left: ReactNode; right: ReactNode; tab: 'evidence' | 'case' | 'copilot'; onTab(t: 'evidence' | 'case' | 'copilot'): void }): JSX.Element` (pure, testable).
  - `export function NotFoundCase(): JSX.Element`.

Behaviour (match mockup screen 2): header (Back → `navigate('/staff' + (state.from ?? ''), { state: { selected } })`, `Esc` does the same unless a dialog is open or focus is in an input; priority, title, AiStateChip with reason, SimBadge, context line, SlaCell, command buttons from `allowedCommands` with pending spinners); grid `300px minmax(0,1fr) 360px` ≥ 1100px, tabs `Evidence · n | Case | Copilot` below 1100px (CSS media query; tab state in component); middle panel: brief + "confidence" + time, plan list, "Needs your decision · n" with open cards first then decided cards (collapsed), Activity timeline with segmented filter All / Conversation / Actions (Conversation = events with `turn`; Actions = `tool|receipt|approval`). Conversation turns show channel label, and when `originalText` exists a "Show original (it)" toggle.
ApprovalCard: header (title, policyReason, expires, SimBadge), meta row (cost, eta, riskIfSkipped, evidence id chips → `focusEvidence`), rationale, alternatives, Edit form generated from `editableFields` (`datetime`→`<input type="datetime-local">`, `money`→`<input type="number" step="0.01">`, `select`→`<select>`), actions only for `allowedDecisions` (+ "Take over" ghost button if `allowedCommands` has `takeOver`); while `pending.has(card.id)`: all buttons `disabled`, spinner + "Sending… waiting for Station"; `actionError[card.id]` renders inline `role="alert"`; non-open cards show `outcome` and status, no buttons. Not-found: `error.status === 404` → "Case not found" + Back link.

- [ ] **Step 1: Write failing tests** (`renderToString(<MemoryRouter><WorkspaceView … /></MemoryRouter>)` with `WORKSPACES['cas-lock-battery']`): output contains `aria-label="Evidence"`, `aria-label="Case"`, `aria-label="Copilot"`; with `pending = new Set([cardId])` the Approve button HTML has `disabled`; with `actionError[cardId]='Simulated provider outage'` output contains `role="alert"` and that text; an `approved` card renders its `outcome` and no `Approve` button; `renderToString(<MemoryRouter><NotFoundCase/></MemoryRouter>)` contains "Case not found".
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(staff): case workspace shell, brief, plan, approvals, timeline`.

### Task 4: Evidence panel + source viewer

**Files:**
- Create: `apps/web/src/staff/case-workspace/evidence/EvidencePanel.tsx`, `.../evidence/SourceViewer.tsx`
- Test: `apps/web/src/staff/case-workspace/evidence/EvidencePanel.test.tsx`

**Interfaces:**
- Consumes: Task 1 `EvidenceSource`, `SourceRecord`, `getClient().getSource`, `onFocusEvidence`.
- Produces:
  - `export function EvidencePanel({ evidence }: { evidence: EvidenceSource[] }): JSX.Element` — header "Evidence · ranked" + count; cards sorted by `score` desc, each `id="ev-<id>"`, `tabIndex=0`, tag `E1 · Telemetry`, score, title, excerpt, "Why: <relevanceReason>"; click/Enter opens `SourceViewer`. Listens `onFocusEvidence` → `scrollIntoView({block:'center', behavior: reducedMotion ? 'auto' : 'smooth'})` + 1.4s highlight class.
  - `export function SourceViewer({ sourceId, onClose })` — native `<dialog>` (`showModal()`), loads `getSource`, shows provenance grid (Source/origin, Recorded, Relevance, Visibility) + body; loading and error states; closes on Esc/✕.
- [ ] **Step 1: Write failing test** (`renderToString`): evidence given out of score order renders highest score first; each card has `id="ev-E1"`-style id and contains "Why: "; header shows the count.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(staff): evidence panel, source viewer`.

### Task 5: Copilot panel + Correct Station

**Files:**
- Create: `apps/web/src/staff/case-workspace/copilot/CopilotPanel.tsx`, `.../copilot/CorrectStation.tsx`
- Test: `apps/web/src/staff/case-workspace/copilot/CopilotPanel.test.tsx`

**Interfaces:**
- Consumes: Task 1 `CopilotMessage`, `CopilotCommand`, `Feedback`, `getClient().sendFeedback`, `CitedText` (from `../evidence/citations`).
- Produces: `export function CopilotPanel(props: { caseId: string; messages: CopilotMessage[]; streaming: CopilotMessage | null; paused: boolean; evidenceIds: ReadonlySet<string>; onAsk(input: { text: string } | { command: CopilotCommand }): void; onHandBack?(): void }): JSX.Element`; `export const COMMAND_LABELS: Record<CopilotCommand, string>` = Investigate, Compare options, Draft guest reply, Retry vendor, Schedule follow-up, Escalate.

Behaviour (match mockup right panel): header "Copilot · this case" + tag "same agent as voice"; message list (`staff` right-aligned inverse bubble, `station` with step list ✓/spinner then `CitedText`, `system` centred mono caps); `draft` rendered in a bubble with "Send to guest" and "Edit" buttons (both disabled with `title="Wired later"` — sending is out of scope); auto-scroll to bottom on new content (`aria-live="polite"` on list); command chips row (`paused` → first chip "Hand back to Station" highlighted, calls `onHandBack`); compose input + Send (disabled while `streaming` or empty); "Something wrong? Correct Station" opens `CorrectStation` `<dialog>` with fields from spec (kind select, should-have textarea, why textarea with hint "helps similar future cases, never changes permissions"), Send disabled until `shouldHave` non-empty, shows "Thanks, recorded" after `sendFeedback` resolves, error inline on reject.
- [ ] **Step 1: Write failing test** (`renderToString`): all 6 `COMMAND_LABELS` render; `paused` renders "Hand back to Station"; a station message with `steps:[{label:'Searched history',status:'done'}]` renders that label; a `draft` renders "Send to guest"; Send button `disabled` when `streaming` non-null.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(staff): copilot panel, correct station`.

---

### Task 6: Integrate — frame, routes, mock mode, delete old UI

Runs after Tasks 2–5.

**Files:**
- Modify: `apps/web/src/staff/StaffApp.tsx` (Frame + mock gate), `apps/web/src/App.tsx:24-27,92-105` (imports + `/staff` routes), `apps/web/src/staff/api.ts` (remove inbox-only helpers no longer imported: `orderCards`, `batchConfirm`, `resultsByCard`, `confirmSelected`, `PRIORITY_ORDER`), `apps/web/src/staff/api.test.ts` (drop tests for removed helpers), `apps/web/.env.example` or `apps/web/README.md` (document `VITE_STAFF_MOCK=1`)
- Modify: `CaseWorkspace.tsx` to pass `<EvidencePanel>` / `<CopilotPanel>` instead of placeholders.
- Delete: `apps/web/src/staff/Inbox.tsx`, `TicketTree.tsx`, `Buildings.tsx`
- Test: extend `CaseWorkspace.test.tsx`

**Interfaces:** Consumes everything above. Produces routes: `/staff` index → `OperationsSheet`; `/staff/cases/:caseId` → `CaseWorkspace`; `*` → `NotFound`.

Behaviour: `MOCK_MODE` → `StaffApp` skips `staff.me()`/`health()`, session actor from `getClient().me()`, renders Frame. Frame: 48px full-width top bar: "arbio station" brand (brand-lime pill on "station"), `Operations` NavLink, `MOCK DATA` amber tag when `MOCK_MODE`, spacer, live indicator, `⋯` `<details>` menu containing `DemoBar` (lead + demoMode only) and `GuestLinkTool` — **menu hidden in mock mode**, actor initials avatar, Sign out. Remove the 760px/`max-w` content constraint for staff; `<Outlet/>` fills `calc(100dvh - 48px)`.

- [ ] **Step 1: Write failing test:** `renderToString` of `WorkspaceView` with real `EvidencePanel` + `CopilotPanel` for `cas-heating` contains `id="ev-E1"` and the brief's `E1` as a `<button`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** root gate `pnpm --filter @arbio-station/web typecheck && pnpm --filter @arbio-station/web test` → PASS; `grep -rn "Inbox\|TicketTree\|Buildings" apps/web/src` → no matches (except `BuildingView` types in api-client, which stay).
- [ ] **Step 5: Manual check:** `VITE_STAFF_MOCK=1 pnpm --filter @arbio-station/web dev`, open `http://localhost:5174/staff`: sheet loads 40 rows on "All"; `j`,`j`,`Enter` opens a case; Approve shows pending then outcome in card, timeline and copilot; `Esc` returns with same row selected and URL params intact; resize < 1100px shows tabs; dark theme (`document.documentElement.dataset.theme='dark'`) readable.
- [ ] **Step 6: Commit** `feat(staff): mount operations workspace, remove inbox/tree/buildings`.
