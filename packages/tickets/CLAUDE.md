# Rules for agents working in packages/tickets

- **Read first:** `CONTRACT.md` (shapes), `RULES.md` (rules + sources), `docs/decisions/0001-event-sourced-case-core.md`.
- **Never modify `arbio_data/`.** It is Arbio's read-only data pack. Never touch other teams' folders.
- **Owner means apartment owner.** Never use "owner" for responsibility: use `responsibleTeam`, `guestOwnerTeam`, `propertyOwner`.
- **The core is pure.** No I/O, no `new Date()`, `Date.now()` or `Math.random()` in `core/`, `domain/`, `detectors/`, `incidents/`, `guest-view/`, `jobs/cleaning-rules.ts`. Use the injected `Clock` and `IdGenerator`. Node `fs` only in `data/load.ts`.
- **Rules are config.** A new or changed business rule goes in `src/config/` (or a small pure function), gets a row in `RULES.md` with its source (HOW_WE_WORK section or data file), and a test.
- **Zod at every boundary.** New command → schema in `domain/commands.ts`, handler in `core/decide.ts`, event(s) in `domain/events.ts`, a case in `core/evolve.ts`, a test. Types come from `z.infer`, never hand-written duplicates.
- **Policy decisions are events.** Denials emit `PolicyEvaluated { allowed: false }`; only impossible commands (unknown ids, invalid transitions) return a `DomainError`. Tier and approver are computed by the core, never accepted from callers.
- **Guest view = templates only.** Never put free text from cases, notes or data into a guest view. Add a no-leak assertion for every new template or tip.
- **Scenarios** live in `test/scenarios/` with a hand-written mapping; no LLM in tests.
- **Before each commit:** `pnpm check` (typecheck + biome + vitest). Conventional commits, small steps. No `any`, named exports only.
- Ambiguous? Choose the simplest sensible option, add it to "Open questions" in `CONTRACT.md`, continue.
