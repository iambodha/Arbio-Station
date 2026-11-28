# Brief S3 — Survey: web apps + the uncommitted WIP — READ-ONLY

Worktree: `D:\Arbio-Station\.wt\survey-web` (detached at origin/integration c3401bf). Do not commit.

## Goal
Map the guest and staff frontends and classify a pile of uncommitted work someone left behind.

## Investigate
1. `apps/web`: guest app (screens, clients, mock clients, i18n, routing) and staff app (`src/staff`:
   Inbox, TicketTree, buildings, demo bar). Which screens use real API vs mocks? Where does internal
   data (reservations, locks, access codes, knowledge) get bundled into the client (blueprint G-004)?
   Where is the "first/last ticket fallback" (G-003)? Original UI work is on `origin/UI_for_users`
   (its design notes `docs/ui-decisions*` and README are worth reading for UX intent).
2. **Uncommitted WIP**: a snapshot of 21 uncommitted files from the old local integration checkout is saved
   as local branch `wip/integration-uncommitted-2026-11-28` in the repo at `D:\Arbio-Station\integration`
   (its parent is b9fb4ad, which is OLDER than origin/integration). Inspect with:
   `git -C D:\Arbio-Station\integration show --stat wip/integration-uncommitted-2026-11-28` and
   `git -C D:\Arbio-Station\integration diff b9fb4ad wip/integration-uncommitted-2026-11-28`.
   It touches apps/api tests, apps/voice server/bridge/config, apps/web staff + clients, tickets load.ts,
   scripts/e2e-local.ts, plus untracked `apps/web/src/clients/api/requests.ts`, `scripts/testing-agents/`
   and `docs/Arbio-Station-GCP-Production-Architecture.pdf` (untracked files may not be in the snapshot —
   check the folder `D:\Arbio-Station\integration` directly for those, read-only).
   For each file: what does the change do, is it already superseded by commits on origin/integration
   since b9fb4ad, and is it worth keeping?
3. What a new employee workspace needs (blueprint S-001..S-011: spreadsheet ops table, 3-panel case
   workspace LEFT evidence / MIDDLE timeline / RIGHT copilot) vs what exists — what can be reused.

## Report → `D:\Arbio-Station\orchestration\reports\S3-web.md`
Sections: Inventory · Real-vs-mock matrix per screen · Defects with file:line (G-*, S-*) · WIP
classification table (file | what | superseded? | keep?) · Reusable components for the new staff
workspace and guest portal · Recommended frontend structure.
