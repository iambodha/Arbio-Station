# Golden path: guest turn → central case

Voice sends final guest turns to the conversations API. Case creation, correlation, planning and approvals happen centrally.

## Start locally

Use Node 24 (target), or Node 22.7+, and `corepack pnpm install --frozen-lockfile`.

Configure separate app environment files from the root `.env.example`:

- `apps/api/.env`: three distinct authentication secrets, `PORT=8787`, `DEMO_MODE=true`, `DEMO_CREDENTIALS_FILE=.env.demo-credentials.json`, and `ALLOWED_ORIGINS=http://localhost:5174`. Use the default in-memory database for disposable demo staff. On startup (dev/demo, never production unless `ARBIO_SEED_PACK=true`) an empty database is seeded automatically from the Arbio data pack (`arbio_data/data`, or `ARBIO_DATA_DIR`) with one log line, so seeded reservations exist out of the box; a restart adds nothing. If the pack directory is missing the API logs it and continues without reservations. The manual `import:pack` and `seed` commands (needed only with `PGLITE_DIR`/`DATABASE_URL` and `ACCESS_SECRETS_KEY`) remain optional. Configure the central LLM provider for interpretation/planning; the integration test below supplies FakeProvider instead.
- `apps/voice/.env.local`: `PORT=3001`, `ARBIO_API_URL=http://127.0.0.1:8787`. Gemini credentials are needed for spoken replies; Gradium credentials are needed for dedicated transcription/translation. Authenticated typed chat can use central without Gemini. Italian Gradium translation needs an explicit target voice override; no default Italian voice is claimed.
- Keep `PORT` in the per-app files; a shared process-level `PORT` would override both apps.

Run from the repository root:

```powershell
corepack pnpm dev
```

Default URLs: API `http://localhost:8787`, voice transport `http://localhost:3001`, guest/staff web `http://localhost:5174` (use the port printed by Vite if occupied). The guest web dev proxy sends `/api/sessions` and its WebSocket to voice.

## Staff and guest access

With the demo API running:

```powershell
corepack pnpm demo:login
```

This reads the locally generated credentials file and prints the demo account password and current TOTP. Sign in at `http://localhost:5174/staff`. The operations sheet is `/staff`; a case workspace is `/staff/cases/<caseId>`.

Use a valid guest link for a seeded reservation, not an anonymous demo session. A signed-in Guest Communication employee or lead can issue one with `POST /guest-links`, JSON `{ "reservationId": "<reservationId>" }`, and the staff session cookie. Open `http://localhost:5174/s/<reservationId>#t=<issued-token>` (the token is in the URL fragment, so it is never sent to a server); the client stores the guest token in session storage and removes it from the URL. Then open `/s/<reservationId>/station`. Tokens are credentials: do not include them in reports or commits. Guest links must be valid for the current stay/checkout window.

## Exercise the path

Type or say:

> the heating in my apartment is not working and it's freezing

1. The guest client creates a voice session with its guest bearer token. Voice opens `POST /v1/conversations`; central derives reservation scope from that token.
2. The final transcript goes unchanged in meaning to `POST /v1/conversations/:id/turns`, with `Idempotency-Key: <turnId>:1`. Partial ASR does not create turns.
3. After central responds **202**, Station relays the returned acknowledgement: “I've passed this to the team; they're reviewing it.” Retryable failures produce pending/degraded copy and retry the same body and turn id. A session-creation outage produces unavailable copy, never scripted demo success.
4. The case appears in `GET /v1/cases`. `GET /v1/cases/:id/workspace` (also `/v1/cases/:id`) contains the problem, conversation transcript in the timeline, planner run and any required approval. Inspect the same case at `/staff/cases/<caseId>`.
5. `GET /v1/conversations/:id/events` supplies guest-safe updates; `GET /v1/cases/:id/events` supplies the staff workspace stream. Voice follows its conversation cursor across reconnects and speaks confirmed `response.final`/handoff/failure copy. It does not infer contractor dispatch or resolution.

For an outage check, stop the API after opening the guest session, send a turn, and confirm pending/degraded copy with no received/submitted claim. Restore the API during retry backoff and confirm one persisted turn and one acknowledgement. Reload after a session-creation failure to reconnect.

## Automated proof

`apps/api/test/conversations/golden-path.test.ts` uses FakeProvider with the real HTTP stack, PGlite, interpretation, correlation, CaseService, planner, approvals and SSE. It verifies 202 → case in operations sheet → transcript in workspace, plus replay, multi-intent and cross-stay isolation.

`apps/voice/apps/server/src/central/http-ack.test.ts` holds the real HTTP adapter's 202 response open: no received acknowledgement is spoken until release; failed requests retain their body and id. Relay tests also cover permanent outage, SSE update delivery and cursor recovery.

```powershell
corepack pnpm --dir apps/api exec vitest run test/conversations --configLoader runner
corepack pnpm --dir apps/voice exec vitest run --configLoader runner
corepack pnpm verify
```

The runner loader is useful on Windows when Vite cannot write its temporary bundled config. Automated tests do not certify real microphone/provider quality; use the spoken path with configured providers for that check.
