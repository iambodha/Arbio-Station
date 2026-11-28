# Lanes: who may edit what (step 1)

Spec: [`arbio-feedback-plan.md`](arbio-feedback-plan.md). Read it, this file, and
`packages/tickets/{README,CONTRACT,RULES,CLAUDE}.md` plus `docs/decisions/0001-*.md` first.

Three lanes run in parallel, each in its own git worktree on its own branch. They are merged
into `ticket-system` in the order **A → B → C**.

## Rules for every lane

1. **Edit only your folders** (table below). Everything else is read-only for you.
2. **Shared types are frozen.** Every file listed under "Frozen" keeps its exported names,
   shapes and signatures. If a change is truly needed, write it into
   `docs/specs/NEEDS-lane-X.md` (what, why, the exact change) and work around it in your
   folders. Do not edit the frozen file.
3. **No new dependencies.** `package.json` dependency lists and `pnpm-lock.yaml` are frozen.
   Everything the spec needs is already installed (zod, hono, @hono/node-server, drizzle-orm,
   drizzle-kit, @electric-sql/pglite, postgres, better-auth, jose, @aikidosec/firewall, tsx,
   vitest, biome).
4. **No questions possible**: choose the simplest sensible option and record it in
   `docs/specs/STATUS-lane-X.md` under "Assumptions".
5. **Quality**: strict TypeScript (no `any`), Zod at boundaries, a test for every rule,
   named exports. Full suite + typecheck + Biome green before every commit. The pre-commit
   hook (`.githooks/pre-commit`, runs `pnpm check` at the root) enforces it; never bypass it.
6. **Commits**: small, conventional (`feat(tickets): …`, `test(api): …`), on branch
   `lane-a` / `lane-b` / `lane-c`. End every commit message with
   `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not push; the orchestrator
   merges locally.
7. **Finish** by writing `docs/specs/STATUS-lane-X.md`: done, not done, assumptions, test
   count (and NEEDS file if any). Commit it.
8. The data pack (`arbio_data/`) is read-only for everyone. Never put access codes, key box
   codes, wifi passwords or guest names/emails/phones into events, logs or responses.

## Setup in a worktree

```sh
source ~/.nvm/nvm.sh && nvm use          # Node 24.22.3 from .nvmrc (the default shell has Node 20!)
pnpm install --frozen-lockfile --offline # from the worktree root; also sets core.hooksPath
pnpm check                               # typecheck + biome + all tests (tickets + api)
pnpm --filter @arbio-station/tickets test   # one package
```

Every Bash call starts a fresh shell: prefix commands with `source ~/.nvm/nvm.sh >/dev/null && nvm use >/dev/null &&`.

## Folders

| Lane | Branch | May edit |
|---|---|---|
| **A, core** | `lane-a` | `packages/tickets/src/core/**`, `src/service/case-service.ts`, `src/incidents/**`, `src/guest-view/**`, `src/detectors/**`, `src/jobs/**`, `src/simulation/**`, `src/domain/status.ts` (implementation only; keep exported names), `src/exports/lane-a.ts`, `packages/tickets/test/**` **except** lane B's test folders, `docs/specs/STATUS-lane-A.md`, `docs/specs/NEEDS-lane-A.md` |
| **B, priority / buildings / agent** | `lane-b` | new `packages/tickets/src/priority/**`, `src/buildings/**`, `src/agent/**` (**except** `src/agent/planner.ts`), `src/relocation/**`, `src/compensation/**`, `src/exports/lane-b.ts`, new `packages/tickets/test/priority/**`, `test/buildings/**`, `test/agent/**`, `test/scenarios/s07*`, `docs/specs/STATUS-lane-B.md`, `docs/specs/NEEDS-lane-B.md` |
| **C, API infrastructure** | `lane-c` | `apps/api/**` (**except** the dependency lists in `apps/api/package.json`; scripts may change), `docs/specs/STATUS-lane-C.md`, `docs/specs/NEEDS-lane-C.md` |

## Frozen (shared, step 0)

- `packages/tickets/src/domain/*.ts` except `status.ts`: `enums`, `common`, `case`, `tree`,
  `drafts`, `commands`, `events`, `learning`, `agent`, `priority`, `intent`, `building`,
  `domain-event`, `guest-case`, `errors`.
- `packages/tickets/src/config/**` (values and keys; propose changes in NEEDS).
- `packages/tickets/src/agent/planner.ts` (Planner port, `validatePlannerOutput`).
- `packages/tickets/src/service/event-store.ts` (EventStore port + in-memory stores).
- `packages/tickets/src/index.ts`: add extra exports only in **your** `src/exports/lane-X.ts`.
- `packages/tickets/src/shared/**`, `src/data/**`, `packages/tickets/test/fixtures.ts`,
  `test/helpers.ts` (lane B: put extra helpers in your own test folders).
- Root: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.nvmrc`, `.githooks/**`,
  `docs/specs/arbio-feedback-plan.md`, this file.

## Decisions already taken (do not reopen)

| Topic | Decision |
|---|---|
| Child cases under an incident | **Live**: each affected guest has an open `case` under the incident (Sarah from her report, Daniel proactively), owned by Guest Communication with its own nextActor. The incident's fix propagates down (FixConfirmed by `parent_incident`); the incident can't close while a child case is open (`open_child_cases` blocker). `merged` remains for true duplicates only. |
| Subtickets | Today's Task is `Subticket`: an entity **inside its parent's stream** (incident or case) with lifecycle (`open`, `in_progress`, `blocked`, `done`, `cancelled`), events, SLA and owner (`owningTeam`, optional `assignee`). Ownership commands take `ticketId` = the stream's root id or one of its subtickets. Child cases (other streams) roll up via `SyncChildTicket` / `SyncParentTicket` written by the service. |
| Handover | Pending until the receiving team (or person) accepts. Tick escalates after `config.handover.acceptWithinMinutes`. |
| Moves | `relocate_guest` is one tap for Guest Communication; `book_hotel` keeps the duty-based approver (Guest Experience on duty, else PM lead). |
| Learning | Own stream `POLICY_STREAM_ID = 'policy'` with `LearningEvent`s. Approved rules are versioned config (`applyPolicy`). Only a staff `lead` approves rules or promotes an action type to `safe_auto`; denials are `LearningPolicyEvaluated` events. |
| Audit envelope | Every event has `sessionId`, `mfaVerified`, `approvedBy`. `Draft.emit(type, payload, { approvedBy })` sets it. Actor type is `actorTypeOf(source)`. |
| Hash chain | One global chain ordered by insert position: `hash = sha256(prev_hash + canonicalJson(event))`, serialised with an advisory lock (lane C). |
| Secrets | Codes are never stored in events; `AccessCodeReleased` carries resource ids only. |

## Integration (after the lanes; orchestrator only)

Endpoints that combine core and API (intake, inbox, decisions, ticket tree, buildings, guest
status, stream wiring), projector into read tables, demo controls, code release, docs
(README, CONTRACT, RULES, SECURITY).
