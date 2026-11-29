# apps/voice: Arbio Station voice server

Express + `ws` server for guest voice/chat sessions (Gemini Live, Gradium, optional Vonage room).
It keeps **no tickets and no Arbio data**: everything goes through the Arbio API
(docs/product/ARCHITECTURE.md §4, §8; CONTRACTS.md §3, §3b, §4).

Browsers reach it at `${WEB_ORIGIN}/voice/...`; the proxy strips `/voice`.

## Run

```
pnpm --filter @arbio-station/voice dev:server      # tsx, reads .env.local
pnpm --filter @arbio-station/voice build           # dist/server/index.js (workspace packages bundled in)
cd apps/voice && node dist/server/index.js         # production start (env from the environment)
```

Configuration: `.env.example`. In production `ARBIO_API_URL`, `INTAKE_WEBHOOK_SECRET` and
`VOICE_GRANT_SECRET` are required. All runtime files live under `DATA_DIR`
(`core/sessions`, `outbox`, optional `recordings`). No fixtures are needed.

## HTTP

| Route | Auth | Notes |
|---|---|---|
| `GET /api/health` | none | provider configuration, API configured, outbox size |
| `POST /api/sessions` | guest token in body (required) | checked with `GET /guest/stay`; 401 when refused, 503 when the API is unreachable. Reservation, unit and time zone come from the API. Returns the guest token only. |
| `POST /api/sessions/:id/operator` | staff join grant | HS256, `aud: voice-operator`, `sid` = this session. Returns `{ operatorToken, humanToken, expiresAt }` for this session only (1 h). |
| `POST /api/sessions/:id/mode` | operator token | `direct` / `translated` (take over), `ai` (hand back) |
| `GET /api/sessions/:id`, `/proposals` | any token of the session | |
| `GET /api/sessions/:id/guidance`, `/trace`, `/export` | human/operator | |
| `POST /api/sessions/:id/end` | any token of the session | |
| `WS /api/sessions/:id/socket` | `authenticate` frame | protocol in `packages/voice-protocol` |

## Confirm before a ticket

Tools: `get_unit_context`, `get_stay_status`, `get_ticket_status`, `propose_ticket`,
`answer_ticket_proposal`, plus `search_public_web`, `inspect_public_page`, `pin_guest_card` when
`TAVILY_API_KEY` is set. `propose_ticket` only shows a `ticket_proposal` card; the guest's tap
(`ticket_proposal_answer`) or a spoken yes (checked against the guest's own words) queues it in
the disk outbox (`OUTBOX_DIR`), which posts `/intake/guest-case` (`guestConfirmed: true`) or
`/intake/intent` with backoff. The real ticket id is sent to the guest card and told to the agent once.

## Guarantees

- Code guard on everything sent to a model (tool results, context, guidance, typed text,
  restored transcripts, supervisor input) and, plus the Wi-Fi password, on everything stored or
  sent to the API. The Wi-Fi password reaches the model only after the guest asked for the Wi-Fi.
- Transcripts are upserted to `/intake/conversations` (start, debounced turns, end + summary).
- Gemini Live session resumption + GoAway handling; full reconnect with transcript replay otherwise.
- Without `GOOGLE_API_KEY` the assistant says plainly that it is unavailable.
