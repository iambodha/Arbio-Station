# Contract change requests

Append one entry per request. Never edit `packages/api-client/src/contracts.ts` or
`docs/product/CONTRACTS.md` yourself: the lead decides and updates them.

Template:

```
## <date> <agent>: <short title>
- What: the change (types, route, field)
- Why: what breaks or is missing without it
- Affects: which apps/agents
- Status: open | accepted | rejected (lead)
```

## 2026-11-29 Agent E (platform): voice server must run behind Caddy in a container
- What: `apps/voice` server config:
  1. accept `HOST=0.0.0.0` (today `loadServerConfig` refuses any non-loopback HOST); docker-compose sets it, the port is never published, only Caddy reaches it;
  2. accept `Host`/`Origin` of `WEB_ORIGIN` / `PUBLIC_BASE_URL` (compose sets both to `https://${DOMAIN}`; the dev proxy keeps `Host: localhost:4000`, and the dev env template sets both to `http://localhost:4000`);
  3. honour `OUTBOX_DIR` (default `${DATA_DIR}/outbox`) and keep every runtime file under `DATA_DIR` (volume `/data`);
  4. `pnpm --filter @arbio-station/voice build` must produce the server bundle at `apps/voice/dist/server/index.js` (no browser console build needed), started with `node dist/server/index.js` from `apps/voice`;
  5. `GET /api/health` stays unauthenticated (container healthcheck, `https://<domain>/voice/api/health`).
- Why: without 1–2 the voice container cannot be reached through Caddy; without 4 the image build fails (`infra/docker/voice.Dockerfile` checks the file exists).
- Affects: Agent B (voice), lead (merge), `infra/docker/voice.Dockerfile`, `docker-compose.yml`.
- Status: open

## 2026-11-29 Agent E (platform): API entry points used by docker-compose and the dev proxy
- What: `apps/api`:
  1. a compiled staff CLI in the image: `node dist/scripts/staff.js create --email … --name … --team … [--role lead]` and `node dist/scripts/staff.js reset --email …` (the RUNBOOK uses this; the root aliases `pnpm staff:create` / `staff:reset` forward to the api scripts `staff:create` / `staff:reset`), printing the enrolment link with `PUBLIC_BASE_URL`;
  2. keep `dist/scripts/migrate.js` (compose `migrate` one-shot service, `DATABASE_URL` only, `?sslmode=disable` on the private network);
  3. work behind a prefix-stripping proxy: `BETTER_AUTH_URL=https://<domain>/api` (dev `http://localhost:4000/api`) with cookies and redirects valid for `/api`; `TRUST_PROXY=true` in compose;
  4. dev default `ALLOWED_ORIGINS` should include `http://localhost:4000` (the env template sets it explicitly);
  5. read `SMTP_URL`, `SMTP_FROM`, `STAFF_ALERT_EMAILS` and call `notifierFromEnv(env)` from `@arbio-station/notify` (implemented: SMTP when both are set);
  6. unset optional variables are absent (compose passes nothing, never an empty string), so the zod schema may keep `.optional()`.
- Why: the RUNBOOK and compose stack depend on these; `pnpm smoke` already passes extra vars (`VOICE_GRANT_SECRET`, `PUBLIC_BASE_URL`, `ATTACHMENTS_DIR`) that the new env schema must accept.
- Affects: Agent A (api), lead.
- Status: open
