# @arbio-station/tickets: the case core

The "ticket core" for Arbio: guest problems become a **ticket tree** (incident → case →
subticket) where every ticket knows who must act next, why it waits and when it may close; a
human-in-charge **agent loop** proposes, people decide on cards, and the system learns from
their corrections. Pure TypeScript domain package: no HTTP, no database, no UI, no LLM. All
I/O is behind ports; [`apps/api`](../../apps/api/README.md) plugs in storage, auth, HTTP and live model providers. This package also exports the central operations model from `src/operations/`; the older ticket-tree core remains available for deterministic rules, fixtures and compatibility routes.

- [`CONTRACT.md`](CONTRACT.md): shapes other teams depend on (ticket tree, nextActor, intents, decision cards, guest view, events).
- [`RULES.md`](RULES.md): every encoded rule with its source in the pack, and where the sources disagree.
- [`CLAUDE.md`](CLAUDE.md): rules for coding agents working here.
- [`docs/decisions/0001-event-sourced-case-core.md`](../../docs/decisions/0001-event-sourced-case-core.md): why event sourcing.

## Run

```sh
nvm use          # Node 24 (.nvmrc at the repo root)
pnpm install     # at the repo root (pnpm workspace)
cd packages/tickets
pnpm test        # vitest: unit tests + scenario replays of situations.json
pnpm typecheck   # tsc --noEmit, strict
pnpm lint        # biome
pnpm check       # typecheck, lint and tests
```

Tests read the data pack from `../../arbio_data/data` (never write to it).

## How it works

```
GuestCaseInput (extraction) ─┐            ┌─> CaseEvent[] ─> EventStore (audit log, timeline)
staff / bot / system command ─┼─> decide ──┤
detector proposal ────────────┘   ▲        └─> evolve ─> Case ─> toGuestView(case, reservation)
                                  │
             ctx: Clock, IdGenerator, ArbioDataSource (read-only), JobPlan snapshot, CoreConfig
tick(now, case, data) ─> SLA / guest-update / escalation / routing events
```

- **Decider:** `decide(command, state, ctx) → Result<CaseEvent[], DomainError>`, `evolve(state, event)`, `replay(events)`. Deterministic (injected clock and ids).
- **Policy in the core:** tiers (`safe_auto | one_tap | human_only`), approvers, compensation ladder, owner consent. Denials are events (`PolicyEvaluated`), not exceptions.
- **Rules are config:** `src/config/` (team hours, staff shifts, SLA, limits, budgets, shared building systems, action policy, handover/shift/learning thresholds).
- **Ticket tree and ownership:** subtickets live in their parent's stream; child cases of an incident are their own streams, kept in sync by `CaseService` (process manager). Claim, release, handover (pending until accepted, escalated after 15 min), shift-end prompts, and a derived `nextActor` on every ticket.
- **Building-aware priority:** `assessPriority` (free unit in the same building / property, guest in the flat, arrival within 24 h), with reasons and sources; re-run on every occupancy change.
- **Agent loop:** a `Planner` (the deterministic rule planner in this package, with output validation behind `validatePlannerOutput`) turns triggers into proposals; `buildDecisionCards` shows each person what they may decide; `runDecision` turns a decision into commands; `LearningService` keeps stats, rule and autonomy suggestions on the `policy` stream; only leads approve.

## Public API (`src/index.ts`)

| Area | Exports |
|---|---|
| Service | `CaseService` (`execute`, `openFromGuestCase`, `openProactive`, `openOrAttach`, `escalateToBuildingIncident`, `mergeIntoIncident`, `rescheduleJob`, `markJobFinished`, `runCleaningConflicts`, `tickAll`, `get`, `list`, `history`), `InMemoryEventStore`, `EventStore` |
| Decider | `decide`, `evolve`, `replay`, `tick`, `computeDueAt`, `resolveActionPolicy`, `approverForAmount`, `availabilityAt`, `nextRegularStart`, `endOfWorkingDay` |
| Schemas / types | `GuestCaseInputSchema`, `CommandSchema`, `CaseEventSchema`, `CaseSchema`, `SubticketSchema`, `ActionSchema`, `ActorSchema`, `ApproverSchema`, `ProposedCaseSchema`, `NextActorSchema`, `IntentSchema`, `ExternalEventInputSchema`, `ProposalSchema`, `DecisionCardSchema`, `DecisionSchema`, `LearningEventSchema`, `DomainEventSchema`, all enums, `DomainError`, `STATUS_TRANSITIONS`, `closeBlockers` |
| Tree / ownership | `deriveNextActor`, `deriveSubticketNextActor`, `deriveBlockingChild`, `deriveChildren`, shift helpers (`src/exports/lane-a.ts`) |
| Priority / buildings | `assessPriority`, `applyOccupancyChanges`, `reassessOnOccupancyChange`, `validateOccupancyChange`, `buildBuildingView`, `findRelocationOptions` |
| Agent / learning | `createRulePlanner`, `validatePlannerOutput`, `mapIntent`, `intentFactCommands`, `buildDecisionCards`, `decisionToCommands`, `runDecision`, `LearningService`, `applyPolicy` (`src/exports/lane-b.ts`) |
| Integration | `isTerminal`, `jobFromRecord`, demo script (`DEMO_BOOTSTRAP`, `DEMO_EVENT_MAP`, …) (`src/exports/integration.ts`) |
| Data | `loadArbioDataSource(dir)`, `loadArbioPack`, `createArbioDataSource`, `ArbioDataSource`, `ResolvedUnit` |
| Incidents | `assessBuildingScope`, `findIncidentCandidates`, `proposeBuildingIncident`, `sharedSystemFor` |
| Detectors | `detectDoubleBookings`, `detectLowLockBatteries`, `detectOutOfOrderEquipment`, `detectCleaningConflicts`, `detectCleanerDayOff`, `findBackupCodeConflict` |
| Cleaning plan | `JobPlan`, `InMemoryJobPlan`, `planCleaningForReservationChange`, `assessLateCheckout`, `assessArrivalReadiness`, `estimateCleaningDuration` |
| Guest view | `toGuestView`, `TEMPLATES`, `GUEST_TIPS` |
| Other | `findReplacementUnits`, `chooseTonightOption`, `suggestCompensation`, `replaySituations`, `situationEvents`, `SimulatedClock`, `SequentialIdGenerator`, `randomIdGenerator`, `defaultConfig` |

### Example

```ts
import {
  CaseService, InMemoryEventStore, InMemoryJobPlan, loadArbioDataSource,
  randomIdGenerator, systemClock, toGuestView,
} from '@arbio-station/tickets';

const data = await loadArbioDataSource('arbio_data/data');
const service = new CaseService({
  store: new InMemoryEventStore(), data, clock: systemClock, ids: randomIdGenerator,
  jobPlan: new InMemoryJobPlan(data.jobs(), systemClock),
});

const bot = { source: 'bot', botId: 'bipo' } as const;
const opened = await service.openFromGuestCase(guestCaseFromExtraction, bot); // Zod-validated
if (opened.ok) {
  const { case: c } = opened.value;
  await service.execute({ type: 'ProposeAction', caseId: c.id, actor: bot,
    actionType: 'book_hotel', params: { nights: 1 }, reason: 'No free unit tonight' });
  const view = toGuestView(c, c.refs.reservationIds[0] ?? '', { data });
}
```

## Scenario replays (`test/scenarios/`)

Each scenario replays `situations.json` on a `SimulatedClock` from the snapshot (Sat 28 Nov
10:00), maps every event to commands by hand (one mapping per scenario, no LLM) and runs `tick`
every 5 minutes in between. "If …" events only run when the test enables them.

| Scenario | What it proves |
|---|---|
| S04 + S02 | Cold shower → building incident (front building, HV Brandl) for `property_management_de` with **live child cases**: Sarah's own case and a proactive case for Daniel (Studio 11, arriving), each owned by Guest Communication; the fix propagates down, the incident closes last; lock battery task before Daniel's arrival; S01 not merged. |
| S07 | A 14:20 booking takes the last free unit in Hofgarten: the repair's priority jumps from low to urgent with reasons naming the booking; the planner switches from "move" to "repair now". |
| S01 | Technician options as one-tap actions for PM; > 300 EUR needs written owner consent; owner out of office → PM lead decides after 60 min; hotel proposed only because no unit is free, waits for the PM lead; part arrives Monday → waits, cannot close, guest told honestly. |
| S08 | Double booking found days ahead; Central Ops, both reservations linked, 48 h penalty warnings, neither guest sees the other; the move is one tap for Guest Communication; no answer is not a yes. |
| S06 | 13:00 late check-out is human_only, 12:00 suggested; cleaner delay + same-day arrival → visible conflict task; honest ready time 15:45 + luggage tip in German; smoke detector separate safety case. |
| S12 | Review threat does not change the amount (121 EUR, not 40 %); bot cannot grant; needs Guest Experience; GX off on Saturday → GC may act within 100 EUR. |
| S05 | Broken washing machine found before arrival; "finished" cleaning reopened by the guest; refund alone does not close. |

## Layout

```
src/operations  central operations model and policy types exported to the /v1 API
src/config      rules as data (teams, SLA, actions, limits, budgets, shared systems)
src/domain      Zod schemas: Case, Subticket, tree, Action, GuestCaseInput, Intent, Proposal, cards, learning, Command, events
src/core        decide / evolve / replay / tick, policy, SLA, availability, tree + nextActor, shifts, backup code release
src/agent       planner port, rule planner, intents, decision cards, runDecision, learning
src/priority    building-aware priority, occupancy overlay and re-assessment
src/buildings   building view
src/data        data pack schemas, ArbioDataSource port + in-memory implementation, loader
src/incidents   building scope and merge candidates
src/detectors   double booking, lock battery, out of order, cleaning conflicts, cleaner day off
src/jobs        JobPlan port + in-memory plan, cleaning rules
src/guest-view  projection, templates (en, de), curated tips
src/relocation  replacement units (HOW_WE_WORK §10)
src/compensation suggested amounts
src/service     CaseService, EventStore port
src/simulation  situation replay harness
src/demo        demo script for the API's /demo controls (situations.json → intake payloads)
src/exports     lane-owned export files (lane A, lane B, integration)
```

## Central operations and integration boundaries

The central `/v1` API uses the operations model exported from `src/operations/` together with API-owned conversation storage, evidence assembly, agent runs, policy checks, durable jobs, action receipts and fix verification. The Gemini gateway and optional provider fallback live in `apps/api`; this domain package itself makes no model or network calls.

The legacy ticket-tree service and in-memory `JobPlan` remain useful for scenario tests and compatibility routes. They are distinct from the central API's persisted execution runtime. Legacy demo reset/advance controls do not reset central operations data.

Scenario replays above are deterministic simulations over fixture data. They prove encoded decisions and lifecycle behavior; they do not book a real technician, change a physical lock or issue a payment. Current external execution adapters in the API explicitly simulate effects. See the [API README](../../apps/api/README.md) for implemented routes, authentication, storage and current `501` limitations.

For package verification from the repository root:

```sh
pnpm --filter @arbio-station/tickets check
```

Broader staff/guest browser and live voice checks are documented in the [web README](../../apps/web/README.md).
