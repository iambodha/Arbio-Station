# Arbio Station runbook (one VM, Docker Compose)

This covers production: Postgres 17, `api`, `voice`, the static `web` image (guest + ops) and
Caddy as the only public entrypoint with automatic HTTPS. Local development is in the root
[README](../../README.md).

```
Internet ──443/80──▶ caddy ──/api/*  (strip)──▶ api:8787 ──▶ postgres:5432
                           ├─/voice/* (strip, WS)▶ voice:3001 ──HMAC intake──▶ api
                           └─/ops/*, /* ─────────▶ web:8080 (static, SPA fallbacks)
```

Files: `docker-compose.yml`, `infra/Caddyfile` (edge), `infra/web.Caddyfile` (static),
`infra/docker/{api,voice,web}.Dockerfile`, `.env` (from `.env.example`).

## 1. What you need

- A Linux VM with 2 vCPU, 4 GB RAM and 20 GB disk or more, in an EU region. Install Docker Engine 24+ with the
  compose plugin.
- A domain name, for example `station.arbio.com`.
- Inbound TCP 80 and 443 (and UDP 443 for HTTP/3) open to the internet. Keep SSH restricted.
- Optional: SMTP credentials for notifications, plus Google (Gemini) and Gradium keys for voice.
  Without the voice keys, voice reports unavailable and chat still works.

## 2. DNS and TLS

1. Create an `A` record (and an `AAAA` record if the VM has IPv6) pointing `DOMAIN` at the VM.
   Wait until `dig +short $DOMAIN` returns the VM's address.
2. Caddy then gets and renews certificates by itself (Let's Encrypt, with ZeroSSL as fallback) on
   its first start. It uses `ACME_EMAIL` for expiry notices. Certificates are stored in the
   `caddy-data` volume, so keep it: deleting it re-issues certificates and can hit rate limits.
3. If certificates fail, run `docker compose logs caddy`. The usual causes are DNS not pointing
   at the VM yet, or port 80 blocked (the HTTP-01 challenge needs it).

## 3. First deploy

```sh
sudo mkdir -p /opt/arbio-station && sudo chown "$USER" /opt/arbio-station
git clone <repo> /opt/arbio-station && cd /opt/arbio-station
git checkout <release-tag-or-branch>

cp .env.example .env && chmod 600 .env
# Fill in .env:
#   DOMAIN=station.arbio.com
#   ACME_EMAIL=ops@arbio.com
#   POSTGRES_PASSWORD=$(openssl rand -hex 24)
#   BETTER_AUTH_SECRET / GUEST_TOKEN_SECRET / INTAKE_WEBHOOK_SECRET / VOICE_GRANT_SECRET:
#     four separate `openssl rand -base64 32` values
#   optional: SMTP_URL, SMTP_FROM, STAFF_ALERT_EMAILS, GOOGLE_API_KEY, GRADIUM_API_KEY …

# Optional, if Node 24 is on the VM (or run it on your laptop against a copy):
#   pnpm check:env --compose .env     → names and problems only, never values

docker compose config --quiet          # fails fast on a missing required variable
docker compose up -d --build
docker compose ps                      # postgres/api/voice healthy, migrate "exited (0)"
curl -fsS https://$DOMAIN/api/health   # {"status":"ok",…}
curl -fsS https://$DOMAIN/voice/api/health
```

Start-up order: `postgres` (healthy), then `migrate` (applies the Drizzle migrations and exits
0), then `api`, then `voice`. `web` and `caddy` start alongside.

## 4. Staff users

Accounts are created only from the command line. Each command prints a **one-time enrolment
link** (`https://<domain>/ops/enroll/<token>`, valid 24 h) to your terminal only, never to the
logs. The link sets the password (12 characters or more) and shows the TOTP QR code. TOTP is
mandatory.

```sh
# Create (the first user should be a lead)
docker compose exec api node dist/scripts/staff.js create \
  --email lead@arbio.com --name "First Lead" --team guest_comm_de_at --role lead

# Reset: lost phone or password. Disables the old credentials and prints a new enrolment link.
docker compose exec api node dist/scripts/staff.js reset --email lead@arbio.com
```

> The compiled CLI path (`dist/scripts/staff.js`) is owned by the API workstream
> (CONTRACT_REQUESTS.md). Locally the same command is `pnpm staff:create -- …` /
> `pnpm staff:reset -- …`.

Teams are the `TeamId` values in `packages/tickets/src/domain/enums.ts`, for example
`guest_comm_de_at`, `property_management_de`. Roles are `member` (default), `senior` and `lead`.

## 5. Guest links

Staff mint a guest link per reservation in the operator app:
`https://<domain>/s/<reservationId>#t=<token>`. The token is in the URL fragment, so it never
reaches server or proxy logs. A link is valid until check-out + 24 h and can be revoked from the
operator app.

A guest can also sign in without a link, with the booking reference (`channelReservationId`) and
the last name on the booking (`POST /guest/sessions`; same token, same expiry). It only works
while the stay is valid for a link (until check-out + 24 h). Demo pairs for local testing (the
data pack is synthetic; the stays run late Nov 2026, so use a clock inside them):

| Booking reference | Last name | Stay |
|---|---|---|
| `5147351108` | Zielińska (also `zielinska`) | 26 Nov to 1 Dec 2026 |
| `HM5XXWHBJE` | Whitfield | 25 to 29 Nov 2026 |
| `DIR-90257` | Lund | covers 28 Nov 2026 |

## 6. Backups and restore

What to back up:

| Volume | Contents | How |
|---|---|---|
| `pgdata` | all events, read models, staff accounts, conversations, attachment metadata | `pg_dump` (below) |
| `api-data` | attachment bytes (`/data/attachments`) | tar the volume |
| `voice-data` | voice sessions and the intake **outbox** (cases not yet delivered to the API) | tar the volume |
| `caddy-data` | TLS certificates and the ACME account | optional (re-issued if lost) |

Daily backup script (`/opt/arbio-station/backup.sh`, keeps 14 days):

```sh
#!/bin/sh
set -eu
cd /opt/arbio-station
DEST=/var/backups/arbio-station; STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$DEST" && chmod 700 "$DEST"
docker compose exec -T postgres pg_dump -U arbio -d arbio -Fc > "$DEST/db-$STAMP.dump"
for v in api-data voice-data; do
  docker run --rm -v "arbio-station_$v:/v:ro" -v "$DEST:/b" alpine \
    tar czf "/b/$v-$STAMP.tgz" -C /v .
done
find "$DEST" -type f -mtime +14 -delete
```

```cron
# crontab -e (as a user in the docker group)
15 3 * * * /opt/arbio-station/backup.sh >> /var/log/arbio-backup.log 2>&1
```

Copy the backups off the VM, for example to encrypted object storage in the EU. They contain
personal data.

Restore (on a fresh VM after section 3, or onto the existing stack):

```sh
docker compose stop api voice
docker compose exec -T postgres dropdb -U arbio --if-exists arbio
docker compose exec -T postgres createdb -U arbio arbio
docker compose exec -T postgres pg_restore -U arbio -d arbio --no-owner < db-<STAMP>.dump
docker run --rm -v arbio-station_api-data:/v -v "$PWD:/b" alpine sh -c 'cd /v && tar xzf /b/api-data-<STAMP>.tgz'
docker run --rm -v arbio-station_voice-data:/v -v "$PWD:/b" alpine sh -c 'cd /v && tar xzf /b/voice-data-<STAMP>.tgz'
docker compose up -d
```

Test a restore on a scratch VM at least once before going live.

## 7. Rotating secrets

Change the value in `.env`, then recreate the affected services with
`docker compose up -d api voice`. Generate every value separately with `openssl rand -base64 32`.

| Secret | Used by | What breaks when it changes | Procedure |
|---|---|---|---|
| `BETTER_AUTH_SECRET` | api | Every staff session ends, so staff sign in again with password + TOTP. Accounts stay. | `docker compose up -d api` |
| `GUEST_TOKEN_SECRET` | api | **Every guest link already sent stops working.** Guests see "Open the link from your booking message". | Rotate only after a leak. Afterwards mint and resend links for current and upcoming stays. |
| `INTAKE_WEBHOOK_SECRET` | api + voice | Voice → API intake is rejected (401) until both have the new value. The voice outbox keeps the cases and retries. | `docker compose up -d api voice` (together) |
| `VOICE_GRANT_SECRET` | api + voice | Operator join grants already issued (≤ 10 min) fail, so staff click "join" again. | `docker compose up -d api voice` |
| `POSTGRES_PASSWORD` | postgres, migrate, api | The api cannot connect until both sides match. | `docker compose exec postgres psql -U arbio -d arbio -c "ALTER USER arbio PASSWORD '<new>'"`, update `.env`, then `docker compose up -d migrate api` |
| SMTP / provider keys | api / voice | Nothing persistent | Update `.env`, then `docker compose up -d api` or `voice` |

Only Postgres's data volume stores the password from its first start. Changing
`POSTGRES_PASSWORD` in `.env` alone does not change it inside Postgres.

## 8. Upgrades

```sh
cd /opt/arbio-station
./backup.sh                                  # always back up first
git fetch && git checkout <new-tag>
docker compose build                         # build new images while the old ones keep serving
docker compose up -d                         # migrate runs first, then api/voice restart
docker compose ps && curl -fsS https://$DOMAIN/api/health
docker image prune -f
```

Migrations are forward-only. To roll back, check out the previous tag, restore the database
backup taken before the upgrade, then run `docker compose up -d --build`.

The api has a single instance (see section 10), so an upgrade drops open SSE streams and voice
sessions for a few seconds. Staff UIs reconnect and replay via `Last-Event-ID`. The voice outbox
retries pending intake. Upgrade outside peak check-in hours.

## 9. Logs and health

```sh
docker compose ps                         # health of every service
docker compose logs -f --since 10m api    # structured JSON logs, no bodies or secrets
docker compose logs -f voice
docker compose logs -f caddy              # access log (query credentials stripped)
```

- Logs rotate through the json-file driver: 5 × 20 MB per service.
- Health endpoints: `https://<domain>/api/health` and `https://<domain>/voice/api/health`. The voice
  endpoint lists which providers are configured.
- Notifications: every attempt is recorded on the ticket timeline (`delivered` true/false with
  a reason). To test SMTP, run `docker compose --profile mail up -d`, set
  `SMTP_URL=smtp://mailpit:1025` and `SMTP_FROM=station@example.com` in `.env`, then run
  `docker compose up -d api`. Open the Mailpit UI with `ssh -L 8025:127.0.0.1:8025 <vm>` →
  http://localhost:8025.

## 10. Known limits (v1)

- **Single API instance.** The SSE bus (`/stream`, with a replay window in memory) and the rate
  limiters run in process. Do not scale `api` beyond one replica until they move to Postgres
  LISTEN/NOTIFY or Redis. A restart clears the replay window, so clients get `reset` and
  refetch.
- **Single voice instance.** Sessions and the outbox live on the `voice-data` volume of one
  container.
- **One database role.** The compose stack uses the owner role `arbio` for both migrations and
  the api. The least-privilege split from SECURITY.md (an `arbio_app` role with
  `SELECT, INSERT` on `events`) is a follow-up.
- **Attachments on local disk** (`api-data`). Back them up with the database. S3-compatible
  storage sits behind the `BlobStore` interface and is not wired yet.
- **No phone line** in v1. Guests use browser voice and chat.
- **Aikido Zen** runs in monitoring mode unless `AIKIDO_BLOCK=true` is set (and `AIKIDO_TOKEN`
  for the cloud dashboard).
- **Caddy config** is checked in CI with `docker compose config` and the image builds. The Caddyfiles are
  validated when Caddy starts: if `caddy` restarts in a loop, read `docker compose logs caddy`.
