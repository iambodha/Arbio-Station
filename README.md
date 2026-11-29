# Arbio Station

Arbio Station is the support desk for guests of Arbio's short-term rentals and for the Arbio
team that looks after them.

- **Guests** open a personal link from their booking message. They see their stay, report a
  problem with photos, make requests and talk to Station by voice or chat. Station always asks
  "Shall I send this to the Arbio team?" before it opens a ticket, then tells the guest the real
  ticket id.
- **Staff** work in one operator app (`/ops/`). It has the ticket list and the case workspace
  (timeline, transcript, photos), a decision inbox and buildings. Staff can also join a live
  guest conversation and hand it back to the AI.

There is one system of record (`apps/api` + `packages/tickets`), and it starts with **zero
tickets**. Arbio's reference data (`arbio_data/`) stands in for their PMS, stays on the server
and is read-only. Product decisions and contracts are in
[docs/product/ARCHITECTURE.md](docs/product/ARCHITECTURE.md) and
[docs/product/CONTRACTS.md](docs/product/CONTRACTS.md). Operations are in
[docs/product/RUNBOOK.md](docs/product/RUNBOOK.md).

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    G["Guest app<br/>/s/:reservationId#t=token"]
    O["Operator app<br/>/ops/"]
  end
  subgraph Edge["One origin: Caddy (prod, HTTPS) or the dev proxy :4000"]
    R{{"/ → guest · /ops/ → ops<br/>/api/* → api · /voice/* → voice (+WS)"}}
  end
  G --> R
  O --> R
  R -->|/api, prefix stripped| API["apps/api (Hono)<br/>auth · tickets · guest · intake · SSE"]
  R -->|/voice, prefix stripped, WebSocket| V["apps/voice (Express + ws)<br/>Gemini Live · Gradium · tools"]
  V -->|"HMAC intake, disk outbox + retry"| API
  V -->|guest-scoped reads with the guest token| API
  API --> DB[("Postgres 17<br/>(PGlite on disk in dev)")]
  API --> FS[("attachments<br/>on disk")]
  API --> PMS[["arbio_data<br/>read-only PMS adapter"]]
  API -->|notify| SMTP(["SMTP"])
  V --> P(["Gemini / Gradium"])
```

| Path | What | Where |
|---|---|---|
| `apps/api` | Hono API, Better Auth (email + password + mandatory TOTP), tickets, guest, intake, SSE | :8787 |
| `apps/voice` | Voice server only (Express + ws) | :3001 |
| `apps/guest` | Guest app (Vite/React), served at `/` | :5174 in dev |
| `apps/ops` | Operator app (Vite/React), served at `/ops/` | :5175 in dev |
| `packages/tickets` | Event-sourced case core + read-only PMS adapter | |
| `packages/api-client` | Typed client + frozen contract types | |
| `packages/ui`, `voice-client`, `voice-protocol` | Design system, browser voice runtime, voice protocol schemas | |
| `packages/notify` | Outbound notifications (SMTP) | |
| `infra/`, `docker-compose.yml` | Dockerfiles, Caddy, the one-VM deployment | |

## Run locally

You need Node 24 (`.nvmrc`; Node ≥ 22.7 works) and pnpm 10.30.3 (`corepack enable`).
No Docker is needed: the API uses PGlite on disk.

```sh
git clone <repo> arbio-station && cd arbio-station
nvm use                      # Node 24.22.3
corepack enable
pnpm install                 # also installs the pre-commit hook (pnpm check)

# 1. Env files (never commit them; templates hold no values)
cp apps/api/.env.example apps/api/.env
cp apps/voice/.env.example apps/voice/.env.local
#    Fill the four secrets in apps/api/.env, each from its own `openssl rand -base64 32`:
#    BETTER_AUTH_SECRET, GUEST_TOKEN_SECRET, INTAKE_WEBHOOK_SECRET, VOICE_GRANT_SECRET.
#    Copy INTAKE_WEBHOOK_SECRET and VOICE_GRANT_SECRET into apps/voice/.env.local as well.
#    Provider keys (GOOGLE_API_KEY, GRADIUM_API_KEY) are optional.
pnpm check:env               # validates every env file it finds; prints names, never values

# 2. Start everything behind one origin
pnpm dev                     # api :8787, voice :3001, guest :5174, ops :5175, proxy :4000

# 3. Create the first staff user (second terminal)
pnpm staff:create --email you@arbio.com --name "Your Name" --team guest_comm_de_at --role lead
#    → prints a one-time enrolment link: http://localhost:4000/ops/enroll/<token> (24 h)
```

Open **http://localhost:4000**. Always use `localhost:4000`, not the individual ports and not
`127.0.0.1` (the proxy redirects that to `localhost`). This is what keeps cookies, CORS and
Origin checks on one origin.

- Operator app: http://localhost:4000/ops/. Open the enrolment link, set a password, scan the
  TOTP QR code, then sign in.
- Guest app: in the operator app, open a reservation and mint a guest link
  (`http://localhost:4000/s/<reservationId>#t=<token>`), or sign in on `/` with a booking
  reference and last name (see "Guest access" below).

`pnpm dev` starts even without voice provider keys. The voice server then reports voice as
unavailable, and guests can still chat. Ctrl+C stops every process tree. The data lives in
`apps/api/.data/` (PGlite and attachments) and `apps/voice/.data/` (sessions and the intake
outbox). Delete those folders to start from zero.

| Command | What |
|---|---|
| `pnpm dev` | everything + proxy on :4000 (`dev:api`, `dev:voice`, `dev:guest`, `dev:ops` run one) |
| `pnpm check` | typecheck + Biome + all tests (the pre-commit hook) |
| `pnpm verify` | script syntax, build, check, smoke (what CI runs) |
| `pnpm smoke` | boots the API on a temp port with on-disk PGlite: `/health` 200, `/tickets` 401 |
| `pnpm check:env` | validates env files (`--api/--voice/--guest/--ops/--compose FILE`) |
| `pnpm staff:create` / `pnpm staff:reset` | staff accounts (one-time enrolment links) |

More detail: [docs/tooling.md](docs/tooling.md).

### Guest access

A guest gets in either way, and both end in the same token for one reservation:

- **Link:** staff mint `/s/<reservationId>#t=<token>`.
- **Booking reference + last name:** the guest app's start screen posts both to
  `POST /guest/sessions`. The reference is the reservation's `channelReservationId`. Spaces,
  dashes and case are ignored in the reference; case and accents in the name. Any miss (wrong
  name, unknown reference, stay over) gets the same 401; 5 attempts per reference and 20 per IP
  per 15 minutes, then 429. Attempts are logged with a hash of the reference, never the name.

Demo pairs from the data pack for local testing: `docs/product/RUNBOOK.md` section 5.

## Deploy on one VM

Docker Compose runs Postgres 17, the api, the voice server, a static web image (guest + ops)
and Caddy. Caddy is the only public entrypoint and gets TLS automatically.

```sh
# On the VM (Docker Engine + compose plugin; DNS A/AAAA for your domain → this VM; ports 80/443 open)
git clone <repo> /opt/arbio-station && cd /opt/arbio-station
cp .env.example .env && chmod 600 .env     # fill DOMAIN, ACME_EMAIL, POSTGRES_PASSWORD, 4 secrets
docker compose up -d --build
docker compose ps                          # all healthy; migrate exited 0
curl -fsS https://$DOMAIN/api/health
```

Then create the first staff user inside the api container (see the RUNBOOK for the exact
command) and open the printed `https://<domain>/ops/enroll/<token>` link.

The full procedure covers DNS, backups, upgrades, logs and limits:
[docs/product/RUNBOOK.md](docs/product/RUNBOOK.md).

## Rotating secrets (summary)

Generate a new value with `openssl rand -base64 32`, put it in `.env` (or the app env files),
then restart. What breaks:

| Secret | Effect of rotating |
|---|---|
| `BETTER_AUTH_SECRET` | every staff member is signed out and signs in again |
| `GUEST_TOKEN_SECRET` | **every guest link already sent stops working**: mint and resend links |
| `INTAKE_WEBHOOK_SECRET` | voice → API intake fails until api and voice share the new value (restart both together; the voice outbox retries) |
| `VOICE_GRANT_SECRET` | operator join grants in flight fail; staff rejoin |
| `POSTGRES_PASSWORD` | change it in Postgres first (`ALTER USER`), then in `.env` |

## Where the data lives

| Data | Dev | Production (compose volumes) |
|---|---|---|
| Events, read models, staff accounts, conversations | `apps/api/.data/pglite` | `pgdata` (Postgres) |
| Attachments (guest photos) | `apps/api/.data/attachments` | `api-data` → `/data/attachments` |
| Voice sessions, intake outbox | `apps/voice/.data` | `voice-data` → `/data` |
| TLS certificates | none | `caddy-data` |
| Arbio reference data (read-only) | `arbio_data/data` | baked into the api image |

Back up `pgdata` (with `pg_dump`) and `api-data`. The RUNBOOK has a cron example.
