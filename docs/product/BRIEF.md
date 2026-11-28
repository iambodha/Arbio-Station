# Lead brief (verbatim from the product owner)

> Branch for this work: **`myron_version`** (the brief says `product/v1`; the owner chose `myron_version`). The PR goes into `integration`. `<WORKER_UI_BRANCH>` = `origin/UI_for_workers` (already merged in Phase 0, together with `origin/rebuild`).

---

You are the lead engineer turning Arbio Station into a product that Arbio's guest team could start using tomorrow. Right now the `integration` branch is a merge of separate hackathon parts: two ticket systems, two operator UIs, mock clients and seeded demo data. Your job is to turn it into ONE coherent, polished product with NO fake data.

Read `INTEGRATION_ANALYSIS.md` in the repo root first. It is a full audit of the current state (architecture, every endpoint, every bug, and where the mocks are), so use it instead of re-auditing from scratch.

Work as an orchestrator with parallel subagents (details below). Move fast, but nothing ships until it is verified.

═══════════════════════════════════════
PRODUCT DECISIONS (already made, don't relitigate)
═══════════════════════════════════════
1. ONE system of record: `apps/api` plus `packages/tickets`. The voice server keeps no tickets of its own: delete the local v2t-tickets store, the console's local ticket mutations, KB drafts and baby tickets (or port anything genuinely useful into the core). Guests and staff only ever see the API ticket id.
2. NO FAKE DATA anywhere:
   - Delete all mock clients (`apps/web/src/clients/mock/*`), MockVoiceClient, seeds, demo presets, DemoSwitcher, the simulated "staff answers", fake prices, fake payment, the fake device panel, hard-coded door codes, and fallback scenarios in UIs.
   - Remove the demo-scenario bootstrap and replay (`DEMO_BOOTSTRAP`, `/demo/advance`, `/demo/reset`, `SimulatedClock`) from the product path. Use real time everywhere.
   - No pre-created tickets. The system starts with ZERO tickets; tickets exist only when a guest or a staff member creates one.
   - Exception: `arbio_data/` is Arbio's reference data (units, properties, reservations, people, knowledge, locks), standing in for their PMS. Keep it, but ONLY on the server, behind a clear read-only "PMS adapter" interface so a real PMS can replace it later. The browser must never bundle it.
   - A feature with no real backend is HIDDEN, not faked: payments, device panel, SMS/WhatsApp toggles, co-guests, roadmap. No "Demo" tags anywhere.
   - When something fails, show an honest error state. Never silently fall back to mock data.
3. Channels: browser voice plus chat for guests (no phone line in this pass). Staff work in ONE operator app.
4. Before creating a ticket, the voice agent asks the guest to confirm ("Shall I send this to the Arbio team?"). No more silent keyword auto-tickets.

═══════════════════════════════════════
PHASE 0: MERGE AND FOUNDATION (you, the lead, alone, before spawning agents)
═══════════════════════════════════════
1. Create a working branch `product/v1` from `integration`.
2. Merge the new worker UI branch `<WORKER_UI_BRANCH>`. If that placeholder is not filled in, find it with `git fetch --all && git branch -r --no-merged integration --sort=-committerdate` and pick the branch with the Arbio worker/operator UI. If it's ambiguous, stop and ask me.
   - Read it fully, then resolve conflicts carefully.
   - Then merge `origin/rebuild` (CI, `scripts/dev.mjs`, the env checker).
3. Compare the three operator surfaces: the new worker UI, `apps/web/src/staff` (/staff) and the Bipo console (`apps/voice/apps/web`). Decide which one is the base of the single operator app. Default: the new worker UI's look, plus /staff's working API wiring, plus the console's live-session features (transcript, takeover). Write the decision in `docs/product/ARCHITECTURE.md`.
4. Freeze the shared contracts before any agent starts, and commit them:
   - The API surface the UIs need: list/search tickets; ticket detail with timeline, transcript and photos; staff-created ticket; guest stay endpoint; guest requests; conversation/transcript linking; notifications. Put them in `packages/api-client` types and `docs/product/CONTRACTS.md`.
   - One shared design system: tokens, typography, components. Base it on the Arbio ark tokens already in `apps/web/src/styles/ark.css`, and put it in a shared package or folder that both UIs import.
   - Repo layout after cleanup. Recommended:
     - `apps/api`
     - `apps/voice` (server only)
     - `apps/guest`
     - `apps/ops` (the operator app)
     - `packages/tickets`, `packages/api-client`, `packages/ui`
     Fix the cross-app relative imports (`apps/web` importing from `apps/voice/apps/web/src`) by moving the shared voice browser runtime into a package.
5. Make sure `pnpm install && pnpm check` passes on the merged branch, commit, and then spawn the agents.

═══════════════════════════════════════
PHASE 1: PARALLEL WORKSTREAMS (spawn subagents, each in its own git worktree)
═══════════════════════════════════════
Give every agent: this whole prompt, INTEGRATION_ANALYSIS.md, ARCHITECTURE.md and CONTRACTS.md, plus the rules below.

Rules for every agent:
- Only touch the directories you own. If you need a contract change, write it to `docs/product/CONTRACT_REQUESTS.md` and tell the lead; never change shared contracts yourself.
- Small commits with clear messages. `pnpm check` must pass in your worktree before you report done.
- Add tests for anything you build or fix.
- Report back with: what changed, what's left, and any risks.

AGENT A: Core + API (`packages/tickets`, `apps/api`, `packages/api-client`)
- Implement the frozen contracts:
  - `GET /tickets` with filters (status, priority, team, assignee, building, unit, reservation, text search) and pagination.
  - A ticket detail response that includes the timeline (events in plain language), the linked transcripts and attachments.
  - A staff "create ticket" command.
  - `GET /guest/stay`, a guest-scoped stay view built server-side, replacing the bundled JSON.
  - Guest requests through `/guest/intents`.
  - Photo upload storage (local disk or S3-compatible behind an interface).
  - An endpoint that attaches a conversation transcript to a ticket.
- Fix the core bugs from the analysis §9.6:
  - #3: the reroute is persisted before the authority denial.
  - #4: prototype pollution; block `__proto__`, `constructor` and `prototype` path segments.
  - #5: a bot must never confirm a fix.
  - #8: redaction. Stop replacing years, postcodes and amounts; cover all free-text fields; handle non-ASCII names.
  - #9: actions that can never execute block closing.
  - #10: backup-code types.
  - #11: the guest-token check-in check uses the raw pack.
  - #12: refuse DEMO_MODE in production and never print credentials.
  - Guest-link revocation.
  - SSE re-auth plus replay via Last-Event-ID.
- Remove the demo routes and demo bootstrap from the product. Real clock only.
- Staff provisioning: replace credentials printed to stdout with a CLI, `pnpm staff:create --email --team --role`, that gives a one-time enrolment link or QR for TOTP.
- Durable by default: Postgres via `DATABASE_URL`; PGlite on disk (not in memory) for local dev. Rebuild the dedupe maps from the store on restart.

AGENT B: Voice (`apps/voice` server + packages)
- Delete the local ticket system. The voice server sends to the API only.
- Intake path:
  - an outbox with retry and backoff, persisted to disk;
  - a fetch timeout (AbortSignal in api-client);
  - submission decoupled from the 4 s tool timeout;
  - a correct spoken message on success or failure.
- Add guest confirmation before a ticket is created. Fix the over-firing intent regexes.
- Tighten keyword triage so concierge chatter never becomes tickets.
- Link each voice session to its ticket(s) and push the transcript plus summary to the API so staff can read it.
- Security:
  - authenticate `POST /api/sessions` (guest token required for guests; staff session or signed request for operators);
  - scope operator tokens to their session;
  - extend the code guard to everything sent to Gemini;
  - fix the MCP guest-readonly Wi-Fi leak;
  - write the guest token's reservation into the session record.
- Add Gemini session resumption plus GoAway handling.
- Add Italian.
- Fix the hard-coded `+01:00`; use the unit's IANA time zone.
- Remove the Bipo console as a separate product. Its live-session features move into the operator app (Agent C); keep only the server APIs they need.

AGENT C: Operator app (`apps/ops`, built from the merged worker UI)
One polished app for Arbio staff:
- Login with 2FA, and a first-time TOTP enrolment flow.
- Ticket list: fast filtering and search, saved views (My tickets, My team, Urgent, Waiting on guest, Overdue), keyboard shortcuts.
- Ticket detail:
  - summary, priority with its reasons, and who acts next;
  - timeline, transcript with audio playback if recorded, photos;
  - children, actions (claim, release, handover, escalate, notes, status, close);
  - guest info.
- Decision inbox (cards, batch confirm).
- Buildings view.
- Live conversations: watch an active guest voice/chat session, take over (direct or translated mode), hand back to the AI.
- Create a ticket manually. Mint a guest link (with QR) for a reservation.
- Real-time updates via SSE with targeted refetch, not "refetch everything".
- EN + DE.
- Loading, empty and error states on every screen. Responsive down to tablet.

AGENT D: Guest app (`apps/guest`)
- Remove every mock client. All data comes from the API using the guest token: stay, tickets, requests, backup code.
- Entry flow: a guest opens their personal link. Without a valid token, show a clean "Open the link from your booking message" screen, not a lookup over bundled data.
- Report a problem, with photos uploaded to the API. Issue detail with live status.
- Requests (only kinds the API supports, no prices or payment).
- Guide (from the server).
- Talk to Station (voice + chat), with the confirmation-before-ticket step visible.
- Emergency.
- Settings (language, theme, accessibility only).
- Remove: Device, Roadmap, the DemoSwitcher, fake notifications, co-guests, SMS/WhatsApp toggles.
- Every string in i18n (EN/DE/IT/FR), including those currently hard-coded.
- Bundle split; no 972 kB single chunk.

AGENT E: Platform (root, `scripts/`, `.github/`, infra files)
- `pnpm dev` starts everything with one command behind ONE origin: a dev reverse proxy serving `/` (guest), `/ops`, `/api` and `/voice`. That fixes the CORS, Origin and localhost-vs-127.0.0.1 problems.
- Docker images for api, voice and both web apps, plus a `docker-compose.yml` with Postgres and HTTPS (Caddy) so it can run on one VM tomorrow.
- CI: typecheck, lint (add Biome to voice and web), tests and build for all workspaces.
- One `.env.example` per app, accurate, validated at startup by the env checker.
- Root `README.md`: what it is, run locally, deploy, create the first staff user, rotate secrets.
- Add notifications: one real outbound channel behind an interface (email via SMTP by default), used for guest status changes and urgent staff alerts. Coordinate the event hook with Agent A through the lead.

═══════════════════════════════════════
PHASE 2: INTEGRATION (you, the lead)
═══════════════════════════════════════
- Merge the agent branches into `product/v1` in this order: A, B, E, C, D. Resolve conflicts and run `pnpm check` after each merge.
- Delete leftovers:
  - `apps/voice/apps/web`, `apps/voice/apps/mcp-server` (unless still needed and secured), `graphify-out/`, the duplicated `apps/voice/fixtures/arbio_data`;
  - stale docs (STATUS-lane-*, NEEDS-*, tasks.md), the local `worktree-agent-*` branches.
- Update or delete every doc that no longer matches the code.

═══════════════════════════════════════
PHASE 3: VERIFICATION (spawn a FRESH QA agent that did not write the code)
═══════════════════════════════════════
The QA agent proves the product works, using Playwright against `pnpm dev` and the docker-compose stack:
1. Fresh start: zero tickets in the system. Create the first staff user with the CLI and log in with TOTP.
2. Staff mints a guest link. The guest opens it and sees their real stay.
3. The guest reports a problem with a photo in the app, and the ticket appears in ops in real time.
4. The guest talks to Station by voice (or chat if no keys). The agent asks for confirmation, a ticket is created, the guest hears and sees the real ticket id, and staff see the ticket WITH its transcript.
5. Staff claim, add a note, hand over, change status, resolve. The guest sees each stage, and the notification is sent (check the SMTP sink).
6. Live takeover: staff join an active guest session and hand back.
7. Kill the API mid-conversation. The voice outbox retries and the ticket arrives once the API is back.
8. Restart everything: all data survives.
9. A grep and bundle audit proves there is no fake data:
   - no `mock`, `seed`, `demo`, `DemoTag` or `DEMO_` in product code;
   - no `arbio_data` in browser bundles;
   - no hard-coded codes, prices or names.
10. Zero console errors, Lighthouse accessibility ≥ 90 on guest pages, every screen checked at mobile and desktop widths with screenshots.
11. Security checks: there's no way to get an operator token without a login, guest A can't read guest B, no codes reach Gemini context or logs.
If any check fails, send it back to the right agent, fix it, and re-run.

═══════════════════════════════════════
DELIVERABLES
═══════════════════════════════════════
- Branch `product/v1`, pushed, with a PR into `integration` whose description summarises the changes.
- `docs/product/ARCHITECTURE.md`, `CONTRACTS.md` and `RUNBOOK.md` (deploy on a VM, create users, back up the DB, rotate secrets, known limits).
- `PRODUCT_REPORT.md`, containing:
  - what was built, what was removed, what was hidden and why;
  - QA results with screenshots;
  - remaining known issues, ranked;
  - what Arbio needs to provide to go live (PMS API access, SMTP, domain, provider keys).
When done, print a 15-line summary plus the exact commands to run it locally and on a server.
