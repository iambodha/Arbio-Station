# Arbio Station API

The central operations backend: **Express 5, TypeScript, Zod contracts, Drizzle ORM and Postgres/PGlite**. Voice, the guest app, the staff workspace and device integrations converge here. A conversation is persisted before it is acknowledged; an action is proposed before it is authorized; an outcome is verified before a case is resolved.

Start with the [project overview](../../README.md), [OpenAPI specification](../../docs/api/openapi.yaml), [architecture](../../docs/architecture/), and [security model](../../SECURITY.md).

## The agent's operational loop

1. **Accept a turn or signal.** Guest messages enter the Conversations API; external, device and PMS signals enter authenticated intake routes. Idempotency prevents retrying a request from creating another copy.
2. **Correlate the problem.** Separate issues in one stay remain distinct; related observations attach to the operational case.
3. **Assemble evidence.** Reservation, unit, equipment, house knowledge, past resolutions and conversations carry provenance. Audience and tenant filters run before model access.
4. **Interpret and plan.** The Gemini gateway produces validated structured interpretations and plans. Rules provide a visible degraded fallback if the model is unavailable.
5. **Authorize.** Tool schemas, scopes, policy tiers and human approvals constrain the proposal. A model response is never execution authority.
6. **Execute durably.** Jobs, leases, idempotency keys, retries, receipts and follow-ups track work beyond the HTTP request.
7. **Verify and explain.** Staff see the trace, ranked evidence, decisions and timeline; guests receive a restricted projection of their own case.

## Local setup

Run these commands from the repository root:

```sh
corepack enable
pnpm install --frozen-lockfile
cp apps/api/.env.example apps/api/.env
# Fill BETTER_AUTH_SECRET, GUEST_TOKEN_SECRET and INTAKE_WEBHOOK_SECRET.
# Generate each separately with: openssl rand -base64 32
pnpm dev:api
```

The API listens on **:8787** by default. Use `pnpm dev` at the root to start API, voice and web together. Shell examples use POSIX syntax; in PowerShell set variables with `$env:NAME='value'` or edit the ignored app environment file.

| Setting | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection. Unset uses PGlite; production requires Postgres and TLS. |
| `PGLITE_DIR` | Persistent local database directory. Unset means an in-memory database. Do not set with `DATABASE_URL`. |
| `BETTER_AUTH_SECRET`, `GUEST_TOKEN_SECRET`, `INTAKE_WEBHOOK_SECRET` | Three different secrets, each at least 32 bytes, for staff sessions, guest links and legacy signed intake. |
| `BETTER_AUTH_URL`, `ALLOWED_ORIGINS` | Public auth URL and exact allowed browser origins. Configure the actual web origin; no wildcard CORS. |
| `ACCESS_SECRETS_KEY` | Base64-encoded 32-byte encryption key for the access-secret vault. Configure explicitly for production; development has a local fallback. |
| `GEMINI_API_KEY` or `GOOGLE_API_KEY` | Central Gemini planner, interpretation and guest answers. The gateway also supports optional OpenAI fallback. |
| `LLM_PROVIDER`, `LLM_FALLBACK_PROVIDER` | Provider selection, including `none` for deterministic local processing. |
| `GEMINI_MODEL`, `GEMINI_FAST_MODEL` | Override reasoning and fast-task models; see [model policy](src/llm/policy.ts). |
| `DEMO_MODE` | Enables legacy demo controls and, with in-memory storage, provisions demo staff. |
| `DEMO_CREDENTIALS_FILE` | Optional local-only credential JSON for automated sign-in. Never commit or publish it. |
| `ARBIO_DATA_DIR` | Read-only Arbio data pack location; defaults to the checked-in fixture pack. |
| `ARBIO_RUNTIME_MODE` | External execution mode. Current adapters support `simulation`; selecting unconfigured live/sandbox execution fails explicitly. |
| `AIKIDO_BLOCK`, `AIKIDO_TOKEN` | Aikido runtime configuration; set import-time settings in the actual process environment. |

The root [environment template](../../.env.example) documents additional model and integration options. Startup validates required configuration without echoing secret values. In development, an empty imported tenant database is populated from the pack; production imports are explicit.

## Authentication and trust boundaries

- **Staff:** Better Auth password sign-in followed by a verified second factor. Default local/demo mode uses TOTP.
- **Vonage Email 2FA:** `VONAGE_2FA_ENABLED=true` enables the feature-flagged Verify v2 email challenge and step-up flow. Configure `VONAGE_APPLICATION_ID` and an RSA key via `VONAGE_PRIVATE_KEY_PATH` or `VONAGE_PRIVATE_KEY`. [Integration guide](../../docs/integrations/VONAGE.md).
- **Guests:** Staff issue a reservation-scoped link. The browser receives `/s/<reservationId>#t=<token>`, strips the fragment and sends the token as a bearer credential. Booking-reference sign-in belongs to the separate `simplified-workflow` branch.
- **Services/devices:** Use registered service credentials and signed intake contracts. Do not put a staff cookie or an unrestricted provider key on a guest-facing device.
- Tenant and reservation scope come from verified credentials, not from a client-supplied body field.

## Current HTTP surface

The authoritative operation IDs, request schemas, scopes, success codes and examples are in [OpenAPI](../../docs/api/openapi.yaml) and [the contract registry](../../packages/contracts/src/api/operations.ts).

| Surface | Representative routes | Responsibility |
|---|---|---|
| Platform/auth | `GET /health`, `GET /v1/system/health`, `GET /v1/me`, `/v1/auth/*` | Liveness, runtime state, staff identity and MFA |
| Guest access | `POST /v1/guest-links` | Issue a link for one reservation |
| Conversations | `POST /v1/conversations`, `POST /v1/conversations/:id/turns`, `GET /v1/conversations/:id/events` | Durable turns, acknowledgements, status, history and SSE |
| Cases | `GET /v1/cases`, `GET /v1/cases/:id/workspace`, `GET /v1/cases/:id/events` | Operations sheet, hydrated case workspace and durable event replay |
| Decisions | Case claim/release, notes, agent-mode and approval operations | Staff accountability and human supervision |
| Agent | `/v1/agent-runs`, `/v1/cases/:id/copilot/messages` | Persisted runs, trace steps, cited answers and copilot interaction |
| Evidence/history | `/v1/sources/*`, `/v1/history/*` | Provenance, retrieved records, verified resolutions and feedback |
| Intake | `POST /v1/intake/device-events`, `/external-events`, `/pms-events`, `/messages`, `/provider-callbacks` | Authenticated observations from fragmented external systems |
| Execution | `/v1/tools`, `/v1/actions/*`, `/v1/integrations` | Typed tools, authorized actions, adapters and receipts |
| Guest projections | `/v1/guest/stay`, `/v1/guest/cases`, requests and notifications | Guest-safe stay details and case progress |
| Verification | `POST /v1/cases/:id/confirm-fix` | Evaluate proof or an explicit staff assertion before resolution |

For `submitTurn`, the idempotency key is `<turnId>:<revision>`. Other mutations follow their registered operation's idempotency and ETag requirements. `/v1` errors use RFC 9457 `application/problem+json`; legacy routes retain their older error envelopes. SSE consumers resume from cursors and deduplicate frames.

## Storage and workers

The current `/v1` path stores case snapshots/history, evidence, conversation sessions/turns, agent runs/frames, jobs, actions, receipts and guest projections in the database. Migrations are in [drizzle/](drizzle/). See the [composition root](src/composition/operations.ts), [case service](src/cases/service.ts), [job runtime](src/jobs/runtime.ts) and [worker entry point](src/worker.ts).

Development starts the worker alongside the API. For production, set `NODE_ENV=production`, configure the required secrets, public origins and Postgres connection, and run a dedicated worker against the same database:

```sh
pnpm --filter @arbio-station/api db:migrate
pnpm build
pnpm --filter @arbio-station/api start
# Separate process, same database and environment:
pnpm --filter @arbio-station/api worker:start
```

Provisioning/import operations need an explicit deployment procedure and credentials. `pnpm --filter @arbio-station/api seed` is a **non-production** helper requiring persistent storage; it is refused in production. The repository Dockerfile builds the API, not a complete hosted stack.

## Verification

```sh
pnpm --filter @arbio-station/api check
pnpm e2e:local
pnpm test:pitch
pnpm test:pitch:voice
```

- Unit/integration tests use PGlite, real HTTP handlers and test credentials; model/provider behavior is injected.
- `e2e:local` exercises the **legacy** demo/ticket route chain and is not proof that every `/v1` operation works.
- Pitch scripts default to isolated web/API ports **15174/18787**. Set `PITCH_WEB_URL` and `PITCH_API_URL` for other ports; local demo credentials and guest-link fixtures must be provisioned first.
- The [pitch browser smoke](../../scripts/pitch-browser.mjs) uses Playwright for staff password/TOTP, guest access, a real report, claim, approval, worker receipt, repair verification and guest-visible resolution.
- The [microphone smoke](../../scripts/pitch-voice.mjs) requires `PITCH_SPEECH_WAV`, configured providers and a running stack. It checks a final transcript, one audible reply, one caption, and microphone restart. It makes live provider calls.

## Compatibility and current limits

Legacy `/tickets`, `/intake/*`, `/guest/*` and `/demo/*` routes remain for compatibility. Their ticket model and demo station are separate from central `/v1` cases. A legacy demo reset/advance is not a reset of the central operations database.

Some registered `/v1` operations still deliberately return `501`: incident persistence/linking, selected problem-correlation mutations, learning suggestions, audit endpoints and subticket completion. Consult route implementations before relying on a catalogued operation. External maintenance, lock, PMS, payment and communications adapters currently simulate effects; a confirmed simulated receipt is not a real technician booking or payment.

In-process event hubs are not cross-process fan-out infrastructure. The staff workspace reconciles durable state as well as listening to SSE. Shared rate limits, production deployment hardening, live operational adapters and broader device validation remain pilot work.
