# @arbio-station/tickets: the case core

The "ticket core" for Arbio: guest problems become **cases** that know who still has to do
what, why they wait, and when they may close. Pure TypeScript domain package: no HTTP, no
database, no UI, no LLM. All I/O is behind ports with in-memory implementations backed by
Arbio's data pack, so an HTTP API, Postgres, ClickHouse or real connectors can plug in later.

- `CONTRACT.md`: shapes other teams depend on (Case, Task, Action, CaseEvent, GuestCaseInput). **Proposal for review.**
- `RULES.md`: every encoded rule with its source in the pack, and where the sources disagree.
- `CLAUDE.md`: rules for coding agents working here.
- [`docs/decisions/0001-event-sourced-case-core.md`](../../docs/decisions/0001-event-sourced-case-core.md): why event sourcing.

## Run

```sh
cd packages/tickets
pnpm install
pnpm test        # vitest: unit tests + scenario replays of situations.json
pnpm typecheck   # tsc --noEmit, strict
pnpm lint        # biome
pnpm check       # all three
```

Node ≥ 20. Tests read the data pack from `../../arbio_data/data` (never write to it).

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
- **Rules are config:** `src/config/` (team hours, SLA, limits, budgets, shared building systems, action policy).

## Public API (`src/index.ts`)

| Area | Exports |
|---|---|
| Service | `CaseService` (`execute`, `openFromGuestCase`, `openProactive`, `openOrAttach`, `escalateToBuildingIncident`, `mergeIntoIncident`, `rescheduleJob`, `markJobFinished`, `runCleaningConflicts`, `tickAll`, `get`, `list`, `history`), `InMemoryEventStore`, `EventStore` |
| Decider | `decide`, `evolve`, `replay`, `tick`, `computeDueAt`, `resolveActionPolicy`, `approverForAmount`, `availabilityAt`, `nextRegularStart`, `endOfWorkingDay` |
| Schemas / types | `GuestCaseInputSchema`, `CommandSchema`, `CaseEventSchema`, `CaseSchema`, `TaskSchema`, `ActionSchema`, `ActorSchema`, `ApproverSchema`, `ProposedCaseSchema`, all enums, `DomainError`, `STATUS_TRANSITIONS`, `closeBlockers` |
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
| S04 + S02 | Cold shower → building incident (front building, HV Brandl) for `property_management_de`, waiting on building management; Daniel (Studio 11, arriving) linked and warned; lock battery task before his arrival and chased; S01 not merged. |
| S01 | Technician options as one-tap actions for PM; > 300 EUR needs written owner consent; owner out of office → PM lead decides after 60 min; hotel proposed only because no unit is free, waits for the PM lead; part arrives Monday → waits, cannot close, guest told honestly. |
| S08 | Double booking found days ahead; Central Ops, both reservations linked, 48 h penalty warnings, neither guest sees the other; no answer is not a yes. |
| S06 | 13:00 late check-out is human_only, 12:00 suggested; cleaner delay + same-day arrival → visible conflict task; honest ready time 15:45 + luggage tip in German; smoke detector separate safety case. |
| S12 | Review threat does not change the amount (121 EUR, not 40 %); bot cannot grant; needs Guest Experience; GX off on Saturday → GC may act within 100 EUR. |
| S05 | Broken washing machine found before arrival; "finished" cleaning reopened by the guest; refund alone does not close. |

## Layout

```
src/config      rules as data (teams, SLA, actions, limits, budgets, shared systems)
src/domain      Zod schemas: Case, Task, Action, GuestCaseInput, Command, CaseEvent, errors, status machine
src/core        decide / evolve / replay / tick, policy, SLA, availability
src/data        data pack schemas, ArbioDataSource port + in-memory implementation, loader
src/incidents   building scope and merge candidates
src/detectors   double booking, lock battery, out of order, cleaning conflicts, cleaner day off
src/jobs        JobPlan port + in-memory plan, cleaning rules
src/guest-view  projection, templates (en, de), curated tips
src/relocation  replacement units (HOW_WE_WORK §10)
src/compensation suggested amounts
src/service     CaseService, EventStore port
src/simulation  situation replay harness
```

## Next steps

1. HTTP API (staff + guest endpoints) over `CaseService`; staff one-tap approval endpoint `POST /cases/:id/actions/:actionId/approve` with the authenticated `Actor`.
2. Postgres `EventStore` (`unique(case_id, seq)`), read models for "my team's open tasks" and "waiting on approval".
3. Wire the extraction output (`GuestCaseInputSchema`) and the voice runtime's action proposals.
