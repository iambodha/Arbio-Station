# Brief W6 — Guest portal: server-side projections, no bundled data, real APIs

Worktree `D:\Arbio-Station\.wt\w6-guest`, branch `rb/w6-guest` (from `main` after wave 1 merged).
Owns: guest parts of `apps/web/src` (screens, clients, domain, ui shell — NOT `apps/web/src/staff/**`) and
`apps/api/src/guest/**` (incl. routes.ts).

## Read
`reports/S3-web.md` (guest defects G-001..G-009 with file:line, real-vs-mock matrix, UX intent from UI_for_users to
PRESERVE: calm sparse portal, status-first home, lime/amber/red semantics), contracts `projections/guest.ts`, guest ops in
`api/operations.ts`; `reports/W3a-cases.md` (`guestCaseOf`), `W1-evidence.md` (stay/property reads, secret vault),
`W4-voice.md` if available (conversations).

## Build
1. **API `guest/`**: `/v1/guest/*` — stay (GuestStay without codes), cases list/detail (exact id only; 404 otherwise),
   requests (late checkout/early check-in/extension become conversation turns/intents → central), notifications,
   backup-code release (the only response with a code; policy-gated + audited). Guest token bound to tenant + reservation +
   stay window (G-002); guest A can never read guest B (test).
2. **Web**: delete `apps/web/src/domain/data.ts` raw pack imports and invented codes; Shell resolves the stay from
   `/v1/guest/stay`; remove first/last-ticket fallbacks (G-003); no-token → explicit sign-in/recovery screen, not a mock world;
   mocks only behind an explicit `VITE_GUEST_SIMULATION=1` with a visible badge; requests/history/notifications from the API;
   attachments via `/v1/conversations/{id}/attachments`; one shared query cache + one event subscription (no per-screen polling).
3. **Bundle scan test**: build the web app and assert the output contains none of the access codes / Wi-Fi passwords /
   reservation emails from `arbio_data` (G-004) — read the values in the test, never print them.
4. Keep the 125 web tests green (update those that asserted mock behaviour, explain each).
Report → `reports/W6-guest.md`.
