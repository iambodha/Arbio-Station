# Context
Continue in this repo on the ticket-system branch. packages/tickets is the event-sourced case core we built (read its README.md, CONTRACT.md, RULES.md, CLAUDE.md and the ADR first). Arbio's data pack and HOW_WE_WORK.md are in the repo.

Arbio's team gave us direct feedback. Build what they asked for:
1. An agentic ticketing system with parent tickets and sub-tickets.
2. Ownership is their biggest pain: at every moment it must be obvious who owns a ticket and whose move it is.
3. Staff login with mandatory 2FA, and a complete record of who did what and when (humans and AI).
4. They manage whole buildings, not scattered flats, so buildings are first-class.
5. Priority depends on the building: broken shower + a suitable free unit in the same building → propose moving the guest, repair becomes low priority; building full → repair becomes top priority. Re-evaluate whenever occupancy changes.
6. An agentic loop that learns, with a human in charge. Human work must be "read and confirm".

Work in phases. After each phase, run typecheck, Biome and all tests, commit, push, and give me a short status. Add a pre-commit check (typecheck + Biome + tests) so a failing commit can't happen again. Pin Node and TypeScript versions (engines + .nvmrc). Show me your plan first.

# Phase 1: domain changes in packages/tickets (~1.5 h)
- **Ticket tree.** Kinds: `incident` (building-scope, optional), `case` (one guest problem, guest-owned by Guest Communication), `subticket` (work for exactly one team). Fields: parentId, children. Promote today's Task to a subticket with its own lifecycle, events, SLA and owner. A parent's status rolls up from its children: it can't close while a child is open, and it exposes `blockingChild` (the open child with the earliest due time).
- **Ownership model.** Every ticket has `owningTeam` and an optional `assignee` (person). Commands: claim, release, hand over (to a team, optionally a person), accept handover, decline handover with reason. A handover is pending until accepted; tick escalates handovers not accepted within N minutes (config). Derived field `nextActor`: always exactly one person, team, guest or external party who must act next, plus a reason. Shift end: tick creates handover prompts for tickets whose assignee goes off duty (team and person availability from people.json config).
- **Building-aware priority.** Pure function `assessPriority(ticket, data, now) → { priority, reasons[] }`. Inputs: severity from category/playbook; whether a suitable free unit exists in the same building, then the same property (fits guest count and beds, available for the remaining nights); remaining stay length; upcoming arrivals in the affected unit. Rule: a suitable free unit means propose relocation (one_tap for Guest Communication, following HOW_WE_WORK §10 order and §10 rules: hold before telling the guest, one option, honest about downgrades) and the repair drops to low; no free unit means the repair escalates (to urgent if the guest is in the flat now). Re-run on every occupancy change (new booking, cancellation, extension, relocation) and emit PriorityChanged with human-readable reasons. Scenario test: an open repair in Hofgarten whose priority jumps when the S07 event "new Airbnb booking for Top 12 at 14:20" takes the last free unit.
- **Building view model.** Per building: units, occupancy now and next 7 days, free units, open tickets by priority, `nextActor` summary.
- **Agent proposals and learning (domain only, no LLM yet).**
  - `Proposal`: what the agent suggests for an event (create tickets/subtickets, owners, priority, actions, guest message draft), with reasons and sources (data file + id).
  - `DecisionCard`: a read-model for humans: title, a two-line summary, the recommended option, alternatives, reasons with sources, consequences, deadline, and the required approver (team/role).
  - `Decision`: confirm / choose alternative / edit / reject, with optional reason and diff when edited. Decisions are events.
  - `RuleSuggestion`: created when the same kind of correction repeats (threshold in config); a lead approves or rejects it. Approved rules are versioned config.
  - `AutonomyStat` per action type: proposals, accepted unchanged, edited, rejected. When acceptance passes a threshold over at least N decisions, emit an AutonomySuggestion; only a human with the lead role can promote an action type to safe_auto, and that promotion is itself an audited event.
  - A `Planner` port with a deterministic rule-based implementation using the existing core and detectors. Leave a clearly marked spot for an LLM planner; any LLM output must be validated by the core like any other untrusted input.
- Voice/chat bots send **intents** (e.g. "guest requests hotel"), never actions; the core maps intents to actions, tiers and approvers.

# Phase 2: apps/api — HTTP API, storage, auth, audit (~2 h)
- New app `apps/api`: Node + Hono + TypeScript, using packages/tickets. Add a minimal pnpm workspace at the repo root if needed, without touching others' folders.
- **Storage:** Postgres via Drizzle ORM with migrations. Use PGlite for local dev and tests (no Docker needed); production uses DATABASE_URL (managed Postgres in an EU region).
  - `events` table: one row per event, unique (stream_id, seq), append-only. The app's DB role gets INSERT/SELECT only on events; document the GRANTs in a migration.
  - **Hash chain:** each event stores hash = sha256(prev_hash + canonical event JSON). Add a verify function and endpoint.
  - Read tables for: ticket tree, team queues, "waiting for approval", building view, audit trail.
  - Personal data (guest names, emails, phones) lives in a separate table referenced by id, never copied into events. Never store access codes, key box codes or wifi passwords in events; store the resource id only.
- **Staff auth:** use Better Auth (or an equivalent maintained TS library) with email + password and **mandatory TOTP 2FA**. Login, 2FA setup and 2FA verify; httpOnly, Secure, SameSite cookies; rate-limited login. Staff accounts have team + role (member, lead). Seed one demo account per team with documented demo credentials (printed by the seed script, never committed as real secrets).
- **Guest access:** signed, expiring token (jose) scoped to one reservation, valid until check-out + 24 h. Every guest query is filtered by that reservation. Guests can only read their own guest view and send messages/intents.
- **Audit:** every event records actorType (staff/guest/agent/system/external), actorId, sessionId, mfaVerified, and for agent actions the approving human. Endpoints: audit trail per ticket, per person, per building.
- **Endpoints** (Zod-validated, typed errors, OpenAPI generated if cheap):
  - POST /intake/guest-case (signed webhook from extraction), POST /intake/intent (from the voice/chat bot), POST /intake/external-event (technician note, email, device event)
  - GET /inbox — decision cards for the logged-in user's team and role, ordered by urgency; POST /decisions (confirm / alternative / edit / reject; supports confirming several cards at once)
  - Ticket tree: GET /tickets/:id (with children and nextActor), claim, handover, accept, decline
  - GET /buildings, GET /buildings/:id
  - GET /guest/status (guest token)
  - GET /stream — server-sent events for live updates
- **Webhook security:** HMAC signature + timestamp check on all /intake endpoints.

# Phase 3: demo controls (~45 min)
- Admin-only, disabled unless DEMO_MODE=true: POST /demo/reset (to the snapshot, Sat 2026-11-28 10:00) and POST /demo/advance (play situations.json events up to a given time through the real intake path, with tick in between). Every change must show up in /stream so the staff UI updates live.

# Phase 4: security hardening and docs (~1 h)
- Aikido Zen: `import "@aikidosec/firewall"` as the very first line of the API entry point; blocking mode via AIKIDO_BLOCK=true; use Zen rate limiting on /guest/* and /auth/*.
- Strict CORS allowlist, security headers, request size limits, no stack traces in responses, structured logs with redaction of personal data and any codes.
- Code release for guests (S02 case): an intent "guest needs backup access" may release a backup code only to the verified guest of that reservation, within the booking window, via a dedicated core action that logs an audit event. The code is never put into proposals, cards, logs or LLM context.
- Pin dependency versions; keep the dependency count low.
- Docs:
  - SECURITY.md: data classification (access secrets / personal data / internal / public), top threats and mitigations (cross-guest access, prompt injection, stolen guest link, leaked codes, webhook spoofing, insider changes → hash chain), how 2FA and the audit trail work, and a note that the data pack contains invented codes and passwords, which may show up as Aikido secret findings
  - apps/api README with setup, env vars and the endpoint list
  - update CONTRACT.md with the decision-card and intent shapes for the frontend and voice teammates

# Quality bar
Same as before: strict TypeScript, Zod at every boundary, tests for every new rule (ownership, handover escalation, rollup, priority reasons, learning thresholds, auth, guest scoping, hash chain verification), all scenarios still passing. If something is ambiguous, choose the simplest sensible option, note it in CONTRACT.md open questions, and continue.
