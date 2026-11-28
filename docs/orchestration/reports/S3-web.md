# S3 — Web apps and saved integration WIP survey

Date: 2026-11-28. Read-only source survey by Codex (S3). Source worktree: `D:\Arbio-Station\.wt\survey-web`.

## Inventory

### Evidence boundary

- Survey HEAD and local `origin/integration` both resolve to `c3401bffbd1bbcebdc65ecc875844dd181723030`. No fetch was performed; conclusions refer to these local refs, not an independently checked GitHub head.
- Original `origin/UI_for_users`: `acd83a968e6c9e237b051b0c459cdf77a2e77e9c`. Read its `docs/ui-decisions.md` and **`apps/guest/README.md`** (the original branch has neither root README nor `apps/web/README.md`). Current integration relocates the guest application under `apps/web`.
- Saved WIP: `42686813746c42892a33f5fc4cbf3ee277d3e71f`, a stash-shaped merge commit whose first parent is `b9fb4addeff4f370bc49979bef52de0a23691fdd`. Inspect its first-parent diff, not a branch merge into current integration.
- `git show --stat` reports **18 tracked files, 180 insertions, 30 deletions**. The brief's “21 files” is not the tracked snapshot count. There are also **five physical untracked files**: one request adapter, three testing-agent source files, and one PDF. The testing directory is one grouped artifact but three files. All five exist in the old checkout and are absent from the WIP commit tree.
- No `AGENTS.md` was found by `rg --files -g AGENTS.md` in this worktree or orchestration. Source worktree was clean before and after inspection. No code was edited, no branch changed, no commit/push made, and no old-checkout files changed.
- Static inspection only: this worktree has no `node_modules`; pnpm was not resolved by `Get-Command`. No build, browser session, test suite, provider call, or external integration was run. “Real API” below means a wired network client, not verified production behavior or real external action execution.

### Frontend modules

| Area | Files and behavior |
|---|---|
| Bootstrap/routing | `apps/web/src/main.tsx` captures guest token before React; `App.tsx` declares React Router browser routes, error boundaries, scroll restoration and document titles. Guest paths under `/s/:reservationId`; staff under `/staff`. Both are statically imported in one application; no separate guest/staff entry or route lazy-loading is declared. |
| Guest frame | `ui/Shell.tsx`, `StayContext.tsx`, `ui/Sidebar.tsx`, `TopBar.tsx`, `BottomTabs.tsx`, `Sheet.tsx`. Shell resolves stay from local JSON, initializes locale and renders a narrow guest column with responsive navigation and notification sheet. |
| Guest domain | `domain/data.ts`, `resolveUnit.ts`, `toGuestView.ts`, `stay.ts`, `stage.ts`, `codes.ts`, `clock.ts`, `types.ts`. Hierarchical property/unit resolution, guest display projection, lifecycle/timezone rules, access-code changes and a demo clock. These are browser-side modules. |
| Client boundary | `clients/types.ts` defines UI-facing service interfaces. `clients/index.ts` composes ticket API wrapper with six always-mock services: requests, notices, history, device, upload and notifications. `clients/api/config.ts` defaults case API to `http://localhost:8787`, overridden by `VITE_API_URL`. |
| Guest auth/API | `clients/api/guestToken.ts`, `captureOnLoad.ts`, `tickets.ts`, `guestMap.ts`. Token in `?t=` is stored in reservation-keyed sessionStorage and removed from URL. Presence of token selects API tickets; absence selects mocks. Server verification occurs through API requests, not browser token inspection. |
| Guest refresh | `clients/useCaseStream.ts` is **5-second polling**, despite the name. Shell and individual issue/home screens independently instantiate it, creating duplicate polling rather than sharing a query cache. |
| Mock state | `clients/mock/store.ts`, `seeds.ts`, `tickets.ts`, `requests.ts`, `history.ts`, `notices.ts`, `notifications.ts`, `device.ts`, `upload.ts`, `deadline.ts`. Seeded scenario data, localStorage persistence, invented scheduling/pricing/payment outcomes, device readings and in-browser media. `markdownHook.ts` writes mock case Markdown through a dev-only Vite middleware. |
| Voice | `clients/voice.ts` imports the voice app's audio/socket/session modules; `/api/sessions` and WebSocket traffic use Vite's proxy to port 3001. Sends reservation guest token when present, tries unitId then retries a 400 without it. `Station.tsx` presents chat/hold-to-talk/transcript. Failure or missing provider configuration switches to scripted `MockVoiceClient`, with demo status visible. This is a different transport from the case API at 8787. |
| Staff clients/auth | `staff/api.ts` constructs shared `createStaffClient`; shared contract is `packages/api-client/src/clients.ts`. Cookie credentials, `/me`, password login, TOTP, MFA setup-required screen, sign-out. `StaffApp.tsx` owns session guard, frame, SSE invalidation and generic loader. |
| Staff screens | `Inbox.tsx`: decision cards, priority/deadline ordering, reasons, alternatives, reject-with-reason, multi-select confirm and per-card denials/results. `TicketTree.tsx`: ticket metadata, next actor, ownership, claim/release, accept/decline handover, escalate and parent/child navigation. `Buildings.tsx`: occupancy/free units/next-seven-days, priority-grouped tickets and next actors. |
| Demo controls | Guest `ui/DemoSwitcher.tsx` is mounted at root and exposed by query/shortcut; resets local mock stores and clock. Staff `StaffApp.tsx:143` DemoBar calls real `/demo/reset` and `/demo/advance`, visible only with server demoMode and lead role. These are separate demo state systems. |
| i18n/design | `i18n/i18n.ts` merges 14 area dictionaries, supports en/de/it/fr, English fallback, per-reservation persisted preference, `<html lang>` and timezone formatting. Staff copy is hardcoded English; it does not use this system. Ark CSS/tokens/fonts, theme preference, reusable display primitives and settings accessibility options already exist. |

UX intent on `origin/UI_for_users`: calm sparse guest portal, status-first home (greeting + one stay line + answer pill + chat line), lime means guest's turn, amber progress, red safety; vertical issue stages, whitespace/dividers rather than cards, five mobile tabs, full-height Station, proposed prices/dates until confirmed. Preserve these guest choices; they do not imply that an employee operations table must remain a narrow guest-style column. README explicitly calls the application a localhost demo and documents whole-data-pack exposure, original operator-token response concerns and font licensing provenance. Treat that README as historical intent: e.g. token-bearing voice session response has already been split in the current server path and should not be described as universally unfixed based on README alone.

## Real-vs-mock matrix per screen

All guest routes below inherit **local fixture stay resolution** from Shell, even when ticket calls use the API. “Token” means the browser has a stored token for that reservation. A tokenless known booking is opened as a demo; it is not rejected as unauthenticated.

| Route/screen | Data read/write | Classification at c3401bf |
|---|---|---|
| `/` Entry | `toGuestView(reference)` finds local reservation ID or external booking reference; navigates to stay | Local fixture lookup; no authenticated booking lookup API |
| `/s/:rid` Home | Local guest/stay, code-change rules; ticket list/answer; notices; BackupCode | Hybrid: ticket API with token, otherwise mock. Notices always mock. BackupCode uses real guest status/reveal endpoints with token; normal stay/code content is local. |
| `issues` Issues | Case list plus reservation notices | Conditional ticket API; always-mock notices |
| `issues/:caseId` IssueDetail | Poll entire reservation list, find exact route ID; answer/reopen; stages/self-fix/photos | Conditional ticket API. Screen's own missing-ID lookup is safe; underlying mutation refresh fallback is unsafe. API projection is latest status/tips, not full durable timeline. |
| `issues/new` ReportProblem | Category/self-fix/photo/urgency wizard; create case | Ticket intent API with token, otherwise mock. Photo upload always mock; photo refs and selfFixTried are omitted from the API intent mapper. |
| `emergency` Emergency | Local safety copy, telephone link; report urgent issue | Static guidance plus conditional ticket creation; no evidence of real emergency dispatch |
| `requests` Requests | Catalog/forms, requested offers/prices, responses/payment-like states | **Always mock** at integration HEAD. WIP attempts partial API submission for three kinds only. |
| `guide` Guide | Search and sections from stay projection: knowledge, Wi-Fi, amenities, rules, technical/check-in material | Browser fixture projection; no API retrieval or source drilldown |
| `stay` Stay | Reservation facts, check-in steps, current/future/expired code display, Wi-Fi and copying | Browser fixture projection, including local access codes; no lock service |
| `history` History | Combined timeline with filter chips from `clients.history.list` | Always local mock history, independent of API ticket/voice activity |
| `station` Station | Live session/text/audio/transcript with language commands; local photo upload | Real voice transport when available; scripted mock on failure; photo upload local. Not a case-specific staff copilot. |
| `device` Device | Temperature/humidity/mic/online/backup-key readings | Always mock, labelled demo; does not control real hardware |
| `settings` Settings | Language/theme/a11y, contact fields, notification switches, co-guests | Local preferences/contact localStorage; channels local React state; no profile/channel/co-guest service |
| `more` More | Navigation to stay/history/device/settings/roadmap | Static UI over local stay context |
| `roadmap` Roadmap | Six translated informational items | Static copy |
| Notification sheet | `clients.notifications` list/subscription/markRead | Always local in-app mock; no push/SMS/WhatsApp delivery |
| NotFound / route errors | Booking/route missing and retry UI | Static states; booking existence still determined by bundled JSON |
| `/staff` guard/login/TOTP | `/me`, `/health`, `/auth/*` | Real API authentication/session guard. Health failure defaults demoMode false. |
| `/staff` Inbox | `/inbox`, `/decisions`, `/stream` invalidation | Real API decision projections/commands, possibly backed by server demo data; no mock staff fallback. No all-case queue in current UI. |
| `/staff/tickets/:ticketId` TicketTree | `/tickets/:id`, claim/release/accept/decline/escalate, guest-link creation | Real API. Current UI lacks initiation of handover even though client exposes it; WIP adds it. |
| `/staff/buildings` BuildingList | `/buildings` | Real API occupancy/ticket aggregates |
| `/staff/buildings/:buildingId` BuildingDetail | `/buildings/:id`, linked tickets | Real API; occupancy table is a seven-day aggregate, not the requested operations spreadsheet |
| Staff DemoBar / GuestLinkTool | `/demo/reset`, `/demo/advance`; `/guest-links` | Real API operations. Guest link contains issued token; do not include generated links in logs/reports. |

## Defects with file:line (G-*, S-*)

Line references are current survey-worktree files unless explicitly labelled WIP. Severity here describes frontend impact, not proof of a live data breach.

| ID | Evidence | Defect / required change |
|---|---|---|
| G-003, P0 | `apps/web/src/clients/api/tickets.ts:37` | `refreshed()` returns exact ID **or `views[0]` or stale `last.get(caseId)!`**. Answer/reopen can show another case or stale success; empty current+cache can violate promised non-null result. Return typed missing/pending/error for the exact ID. |
| G-003, P0 | `apps/web/src/clients/api/tickets.ts:64` | `createCase()` uses matched response ticket ID **or `views.at(-1)`**. Can navigate to an unrelated last case when new ID is missing/delayed/null. Lines 67–70 then fabricate a guest view and acknowledgement if no current case exists. Intent acceptance and projected case availability need separate honest states. |
| G-004, P0 | `apps/web/src/domain/data.ts:1`, `:66`, `:77` | Static imports of complete units/properties/reservations/smart_locks/knowledge JSON enter browser module graph; `raw` retains all records and lookup accepts arbitrary known reservation/reference. Type assertions are not data stripping. Synthetic fixture status does not make this a safe production architecture. |
| G-004/G-005, P0 | `apps/web/src/domain/toGuestView.ts:13`, `:16`, `:34`, `:43`; `apps/web/src/ui/Shell.tsx:30`; `apps/web/src/screens/Entry.tsx:29` | “Security boundary” comment is misleading: filtering is client-side after delivery. Key-box steps are hidden unless a client option is enabled, while source remains shipped. Access codes and guest-faq knowledge are filtered locally. Move projection/authorization to the API, remove fixture imports, and use server-issued scoped stay/access views. A valid new API reservation absent from fixtures cannot open this Shell. |
| G-001/G-002 | `apps/web/src/clients/index.ts:13`; `apps/web/src/clients/api/tickets.ts:9`, `:42`, `:46`, `:51`, `:75` | No-token silently means mock, not an auth-required state. `getCase`/mutations also depend on process-local case→reservation owner map populated by list calls. Require explicit simulation mode; route operations by reservation+case instead of a warmed global cache. This does not establish a backend auth bypass; it establishes ambiguous browser behavior. |
| G-001 | `apps/web/src/clients/index.ts:14`; `apps/web/src/screens/Requests.tsx:31` | Stay requests remain entirely mock while live tickets may update. WIP is partial and still cannot supply authoritative request reads/responses. |
| G-007 | `apps/web/src/clients/mock/upload.ts:9`; `apps/web/src/screens/ReportProblem.tsx:53`; `apps/web/src/clients/api/guestMap.ts:84` | “Upload” resizes into data URL or uses browser blob; no private object storage. `newCaseToIntent()` sends text/category/urgency only, dropping photos and attempted self-fix evidence. Station also only adds uploaded photo to local message state. |
| G-006/G-008 | `apps/web/src/clients/index.ts:14`; `apps/web/src/clients/mock/history.ts:9`; `apps/web/src/screens/NotificationsPanel.tsx:3` | History/notifications are mock-derived, not unified voice/web/server events. NotificationsPanel also imports mock Markdown side effect; dev writer is not an authoritative evidence store. |
| G-001/G-006 | `apps/web/src/clients/voice.ts:197`, `:205`, `:209` | Production transport degradation switches to scripted mock. UI does label demo voice, but failure must not continue operational conversation as if centrally persisted; use explicit degraded/retry/handoff and a deliberate simulation mode. |
| G-009 | `apps/web/src/clients/voice.ts:117`; `apps/web/src/clients/api/guestMap.ts:31`, `:59` | Voice language setter updates local message language, without session restart in this function; README documents Italian→English voice fallback. API derived questions contain hardcoded English and `urgent` is inferred from waiting-for-you rather than actual urgency. UI localization exists but canonical multilingual communication needs integration verification. |
| S-001/S-002/S-003 | `apps/web/src/staff/Inbox.tsx:25`, `:61`; `apps/web/src/staff/StaffApp.tsx:133` | Primary landing is unvirtualized decision-card list in max-760px frame. No operations rows, complete column set, saved/shareable filters or portfolio search. WIP queue adds a list, not a virtualized table. |
| S-004 | `apps/web/src/App.tsx` staff routes; `apps/web/src/staff/TicketTree.tsx:45` | Ticket page replaces outlet; no large workspace overlay/adjacent route preserving table context, selection and scroll. Generic ScrollRestoration is not a table-preserving case workspace. |
| S-005/S-006 | `apps/web/src/staff/Inbox.tsx:16`, `:114`; `apps/web/src/staff/TicketTree.tsx:84` | Sources render as comma-separated file/ID text, without clickable originals, ranking/relevance or history/contact/repair/policy investigation. `note` is accepted but not displayed. |
| S-007 | `apps/web/src/staff/TicketTree.tsx:77`, `:101` | Metadata and child tree exist; no middle-panel chronological transcript, AI brief, complete plan, pending tool actions, execution receipts or verified outcome timeline. Latest guest status updates are not a substitute. |
| S-008/S-009/S-011 | `apps/web/src/staff/TicketTree.tsx:41`; `apps/web/src/staff/StaffApp.tsx:135` | Staff routes render no copilot or agent-command surface. No streamed retrieval/tool lifecycle, case conversation, investigate/compare/draft/retry/follow-up controls. Reusing guest Station would preserve a separate voice session boundary instead of sharing central case intelligence. |
| S-010 | `apps/web/src/staff/Inbox.tsx:88`; `apps/web/src/staff/TicketTree.tsx:91` | Confirm/alternative/reject and ownership takeover are reusable, but consequential action cards are separate from ticket evidence; no free edit action or case-local agent takeover control. Claiming ticket ownership is not equivalent to pausing autonomous execution. |
| S-009 / freshness | `apps/web/src/staff/StaffApp.tsx:25`, `:32`, `:37`; `apps/web/src/clients/useCaseStream.ts:20` | Staff silently ignores stream errors; loader retains old data and lacks request-generation fencing. Navigating ticket A→B can retain A while B loads, or let an older response overwrite newer selection. Guard against stale responses and show reconnect/staleness. Guest polling likewise has no shared cache and overlaps requests. Static race finding; not reproduced in browser. |
| S-014 related | `apps/web/src/staff/api.ts:30`; `apps/web/src/staff/Inbox.tsx:40` | Batch confirmation includes every selected current card; no frontend homogeneous/low-risk restriction. Backend permission checks/denials remain authoritative, but UI should not present arbitrary selected decisions as safe bulk approval. |

G-004 import path in detail: `main.tsx → App.tsx → Shell.tsx / Entry.tsx → toGuestView.ts → data.ts → arbio_data/data/{units,properties,reservations,smart_locks,knowledge}.json`. `resolveUnit.ts:1` and `mock/notices.ts:3` also retain that data module. `data.ts:57` appends invented demo lock records. Access values are intentionally not reproduced here. Hiding UI, setting a token or changing TypeScript Raw* types cannot remove these downloaded records. A production build/bundle scan remains required after refactor; none was run here.

## WIP classification table

“Superseded?” compares first-parent WIP changes against the **net diff and path history from b9fb4ad to local origin/integration c3401bf**. “No (unchanged)” means that exact tracked path is unchanged on that range, not a claim that its surrounding APIs have not evolved. Avoid cherry-picking the stash-shaped merge wholesale.

| File | What the change does | Superseded? | Keep? |
|---|---|---|---|
| `apps/api/test/zen-start.test.ts` | Splits source with `/\r?\n/` so CRLF does not break exact first-import assertion. | No (unchanged). | **Yes**, small Windows portability fix. |
| `apps/api/vitest.config.ts` | Sets hookTimeout 30s and maxWorkers 4, retaining 20s test timeout. | No (unchanged). | **Conditional**: useful local PGlite/resource accommodation; measure on CI rather than treating larger timeout as correctness fix. |
| `apps/voice/apps/server/src/app.ts` | Verifies guest token before session creation, derives reservation and missing unit from verified stay, then links token. Invalid token no longer creates and immediately ends a session. | No (unchanged); c3401bf still creates session before attachGuestToken. | **Yes, adapt**. Bind both reservation **and unit** to verified server stay. WIP preserves caller-provided unitId; validate/reject a mismatch. Distinguish upstream verification outage from invalid credentials rather than collapsing all failures to 401. |
| `apps/voice/apps/server/src/arbio/arbio.test.ts` | Adds verifyGuestToken test asserting GET guest status and no session link mutation. | **Not superseded**, but 1458470 modifies this file with title/dedupe tests. | **Yes**, merge test addition while preserving newer tests; also add session route/mismatched-unit/failure coverage. Depends on bridge addition. |
| `apps/voice/apps/server/src/arbio/bridge.ts` | Adds nonmutating verifyGuestToken; changes mintAfterPhoneVerification to signed intake client's guestToken method instead of manual requestGuestToken helper. | **Not superseded**, but 1458470 adds tidyStaffText/voiceTitle and lastCaseSignature dedupe to same file. | **Yes, selective** for token verifier; client consolidation is reasonable (both helpers already target signed `/intake/guest-token`, so no proven endpoint bug fixed). Preserve current title work. Audit newer coarse dedupe separately against blueprint; do not overwrite file with old WIP. |
| `apps/voice/apps/server/src/config.ts` | Adds localhost/127.0.0.1 port 5174 allowed origins; parses explicit extended-tools false as false. | **Partial/conflicting**: bcf9851 enables tools on true OR Tavily key unless explicit false, but does not persist explicit false into config. Port change absent. | **Keep origin support**, reconcile tri-state flag with current Tavily behavior. Blindly replacing current block loses concierge default. |
| `apps/voice/apps/server/src/index.ts` | Enables executeVoiceTool by default whenever arbioBridge exists unless config explicitly false. | No (unchanged), but runtime config default evolved in bcf9851. | **Rework**, do not restore broad implicit tool enablement without policy decision. Pair with explicit false parsing and one central planner/tool authority; test true/false/unset with bridge/Tavily combinations. |
| `apps/voice/packages/core/src/store.test.ts` | Skips POSIX 0600 mode assertion on Windows; keeps no-raw-token and digest auth assertions. | No (unchanged). | **Yes** as platform test correction; not proof that Windows file ACL security is verified. |
| `apps/voice/packages/v2t-tickets/src/kb-loop.ts` | Strips entity-looking IDs before phone-number PII detection to prevent numeric UUID suffix false positives. | No (unchanged). | **Keep intent, tighten**. Broad `[a-z0-9_-]+` after entity prefix can hide arbitrary phone-like content. Require exact identifier shapes; add true phone/ID/adversarial tests before adoption. |
| `apps/web/src/clients/api/guestMap.test.ts` | Imports untracked requestToIntent and tests three supported mappings plus unsupported parking. | No (unchanged). | **Yes with adapter**, otherwise the tracked snapshot has an unresolved import. Fixed fixture checkout-time expectation needs controlled fixture. |
| `apps/web/src/clients/index.ts` | Wraps requests with withApiRequests while preserving tokenless/mock paths. | No (unchanged). | **Rework with adapter**, use explicit API/simulation mode and per-capability state; avoid silent mixtures. Requires untracked requests.ts. |
| `apps/web/src/screens/Requests.tsx` | Adds DemoTag to heading only when no guest token. | No (unchanged). | **No as-is**: token-bearing users still receive mock rows, mock unsupported kinds and mock responses; token presence cannot truthfully indicate all-real requests. Use per-row/capability simulation markers. |
| `apps/web/src/staff/Inbox.tsx` | Fetches staff.queue beside inbox, refreshes both after decisions, renders team queue list with ticket links/priority/status/assignee/due. | No (unchanged); shared queue API already exists. | **Yes as reusable queue data wiring**, integrate into S-001 table rather than extending card landing permanently. WIP ignores queue load error and hides empty queue, which must be addressed. |
| `apps/web/src/staff/StaffApp.tsx` | Adds six hardcoded demo reservations to guest-link datalist. | No (unchanged). | **Demo-only**. Unlike existing DemoBar, datalist is not gated by demoMode/lead. Gate or move into demo tooling; production needs authorized reservation search. |
| `apps/web/src/staff/TicketTree.tsx` | Adds initiate-handover form (target TeamId, required reason) using existing staff.handover endpoint, gated by owning-team/lead and no pending handover. | No (unchanged). | **Yes**, useful missing command. Keep draft/error recovery: WIP closes and clears reason before request succeeds. Reset state on ticket change and prefer explicit submit button/common form helper. |
| `apps/web/vite.config.ts` | Converts contracts alias URL.pathname to fileURLToPath for Windows drive paths and changes bind host from 127.0.0.1 to localhost. | **Partial alternative**: dc0811d adds fs/path browser stubs; Windows conversion remains absent. | **Keep fileURLToPath selectively across all aliases**, retain current shim aliases. Host change is optional environment behavior, not an intrinsic fix. Coordinate with origin allowlists. |
| `packages/tickets/src/data/load.ts` | Moves node fs/path imports into readJson dynamic imports to reduce browser import-time Node dependency. | **Problem already worked around** in web by dc0811d stubs; this loader file itself unchanged. | **Defer as workaround**. Prefer browser-safe package exports separating domain/contracts from Node data loader. Dynamic imports still need bundler verification; not sufficient evidence that browser packaging works. Do not undo current shim fix before replacement passes build. |
| `scripts/e2e-local.ts` | Spawns process.execPath with explicit apps/api/node_modules/tsx/dist/cli.mjs for API and test runner, avoiding Windows pnpm command spawning. | No (unchanged). | **Yes**, verify tsx layout and cleanup/exit propagation on Windows and CI after dependencies are installed. |
| **Untracked** `apps/web/src/clients/api/requests.ts` | requestToIntent maps late checkout (fixture checkout + clamped 1–6 hours), early checkin, extension date to strict intents. withApiRequests submits those with token, caches submitted rows in memory, merges mock list, routes every response to mock. | Absent from WIP tree and c3401bf. Confirmed physical file 3,438 bytes. | **Salvage mapper and submission logic, redesign reads**. No authoritative request list or persisted submitted rows; reload loses API request list and returns mock rows. Unsupported kinds silently mock. Uses toGuestView fixture dependency, English status copy and demo clock. Require server stay/time, durable ticket/request IDs and API response lifecycle. |
| **Untracked** `scripts/testing-agents/types.ts` | Types for guest/support logs, decision observations, deterministic checks, rubric, verdict and suite reports. | Absent from WIP and integration tree. Physical file 6,631 bytes. | **Keep as eval scaffolding**, align with canonical cases/evidence/receipts and outcome verification. Types do not implement runner or judge. |
| **Untracked** `scripts/testing-agents/scenarios.ts` | S01–S14 enrichments, world beats, mustDo/mustNotDo; fixture catalog loader; defaults S01/S02/S04/S06; forbidden-code collector. | Absent from WIP and integration tree. Physical file 25,590 bytes. | **Keep as eval corpus seed**. Catalog silently skips scenarios without enrichment; assert all 14 expected. Secret collector comment promises Wi-Fi passwords but implementation only reads smart_locks and numeric code/PIN strings, catches failures and returns partial/empty set. Strengthen leak detection and fail on missing fixtures. Never emit collected values. |
| **Untracked** `scripts/testing-agents/virtual-mic.ts` | Gemini TTS with fallback to Live, PCM16 WAV encoding, Playwright WebAudio getUserMedia injection, push-to-talk via Space. | Absent from WIP and integration tree. Physical file 12,729 bytes. | **Keep experimental voice QA helper**, add dependency/runner integration and timeouts/cleanup/explicit live-cost mode. It invokes real provider calls; not run here. UI locator first button[aria-pressed] and fixed 400ms mic delay are brittle. Only three files exist in this folder: no actual guest/staff agents, orchestrator or judge implementation. |
| **Untracked** `docs/Arbio-Station-GCP-Production-Architecture.pdf` | Six-page design proposal: GCP gateway/API and sticky voice pools, city/portfolio sharding, Redis, task scheduling, storage/security, scaling/cost model and engineering upgrade path. | Absent from WIP and integration tree. Physical file 433,976 bytes; extracted text confirms six pages. | **Archive as proposal/reference**, not validated production plan or implementation. It asserts flat sub-25ms tail latency / scale and “unchanged pure domain core” without supplied benchmark proof. Reconcile with blueprint's central planner, durable execution and measured scaling before accepting. Consider editable ADR/source alongside PDF. No visual layout QA performed; classification uses extracted text only. |

Recovery groups: (1) CRLF/Windows test and e2e portability; (2) session/token verifier plus tests; (3) staff handover/queue; (4) request adapter+index+screen+tests **as one revised unit including untracked source**; (5) voice flag policy reconciliation; (6) eval scaffolding/document archive. Each should be reviewed independently by integration manager. Restoring only tracked WIP creates missing `./requests` imports in two modules. Restoring all 18 old files overwrites later fixes in bridge/tests/config/Vite.

## Reusable components for the new staff workspace and guest portal

| Blueprint requirement | Existing reusable pieces | Work still needed |
|---|---|---|
| S-001 operations sheet | staff API queue, priority ordering/tone, deadline/team formatting; WIP queue renderer as field mapping | Virtualized rows, stable keys, pagination/cursors, keyboard focus/selection, 1,000+ row benchmark |
| S-002 columns | TicketTree/building data already exposes ticket/title, priority, status, ownership, due, nextActor; guest-link reservation association | Typed portfolio projection joining property/stay and adding AI state, next action/waiting-on, SLA and confidence; do not derive those from status heuristics |
| S-003 saved filters/search | React Router URL/query facilities; some guest history chips/guide search interaction patterns | Server filters/sort/search, URL-backed state and persisted views: needs me, AI managing, waiting, SLA risk, property/team/type |
| S-004 case workspace | Router, Sheet dismissal/focus behavior and scroll restoration as primitives | Wide three-panel case route/overlay preserving table query/scroll/selection. Current staff 760px layout needs replacement. Sheet is a starting primitive, not a finished workspace. |
| S-005/S-006 evidence | Existing reason/source shapes and priority reasons | Ranked retrieval with relevance reason/confidence/provenance, permissioned source IDs and open-original viewer for conversations/repairs/contacts/incidents/policies/knowledge |
| S-007 middle timeline | ActorLine, ownership/handover/child tree, StageList, ChatLine, status/error/loading primitives, SSE event invalidation | Unified timestamped conversation+case events, case brief, plan, proposed/approved/running/waiting/failed/verified actions and receipts. Guest StageList can inform visuals but not serve as staff audit model. |
| S-008/S-009 copilot | ChatLine and guest conversation presentation; shared API client infrastructure | New case-bound conversation against central planner/context/tools, evidence references and understandable tool progress; do not instantiate independent voice planning session |
| S-010 actions | Inbox Card confirm/alternative/reject, denial/result presentation; claim/release/accept/decline/escalate; WIP handover form | Extract from Inbox into shared case action components, add edit/approval preview/receipt and explicit pause/take-over of autonomous work |
| S-011 instructions | Existing typed intent/command transport patterns | Case agent-run API for investigate/compare/draft/retry/schedule/escalate with policy-gated typed actions, asynchronous progress and durable results |
| Guest portal | Ark tokens/theme, responsive shell/navigation, language dictionaries, home answer pill, stage timeline, issue wizard/self-fix, request forms, guide search, emergency hierarchy, backup-code reveal component | Replace local source projection and mock workflows with scoped APIs; preserve sparse guest UX and avoid exposing internal reasoning/vendor/private history. Correct fallback and media gaps first. |

Existing unit tests cover guest projection/stages/lifecycle/codes, catalog/forms logic, guide search, i18n, API mappers/token capture, staff sorting/batching and voice message mapping. These are useful behavior specifications; they do not prove the requested workspace, integrated guest request flow, real uploads or live tool execution. Root `build` script currently selects tickets/api-client/api, **not web**; the manager must explicitly run `pnpm --filter @arbio-station/web build` as well as relevant checks when recovering UI work. Web lint currently only echoes “no linter configured”.

## Recommended frontend structure

Keep `apps/web` as the delivery app initially, with independent guest and staff route entry chunks and common presentation primitives. Separate domain/API contracts from server data-loader exports so browser clients never depend on the tickets barrel's Node loader. A future deployment split can follow measured needs; it is not necessary to build the workspace.

```text
apps/web/src/
  app/                    router, providers, route errors
  shared/ui/              Ark tokens, controls, sheets, status/loading/error states
  shared/api/             API config, auth, query cache, event subscriptions
  guest/
    routes/               entry, home, issues, requests, guide, stay, Station
    components/           guest timeline, answer pill, backup-code reveal
    api/                  scoped stay/case/request/media/channel clients
    i18n/                 existing area dictionaries and locale lifecycle
  staff/
    auth/                 current login/TOTP/session guard
    operations/           virtual table, columns, filters, saved views
    case-workspace/       workspace shell and route/table state preservation
      evidence/           ranked sources and original-source viewer (LEFT)
      timeline/           brief, conversation, plan, actions, receipts (MIDDLE)
      copilot/            central agent conversation/tool progress (RIGHT)
    buildings/            existing occupancy/incident drilldowns
    components/           action cards, ownership/handover, ActorLine
  simulation/             explicit demo adapters/fixtures, separately gated
packages/api-client/      authoritative typed HTTP/event contracts
```

The client should consume server-created GuestStay, GuestCase, OperationsRow, CaseWorkspace, EvidenceSource and AgentRun projections (names illustrative, not existing contracts). API owns tenant/reservation authorization, guest-safe filtering, source access and durable action status. Expose accepted/pending-projection/missing/failed explicitly, require exact IDs and preserve idempotency keys across retry. Add private attachment IDs and signed URLs rather than data/blob URLs.

Use a shared query cache keyed by authenticated tenant/reservation/case and one event subscription per auth surface to invalidate scoped data. Fence route-change responses, show reconnect/stale states and use polling only as a deliberate fallback. Keep table query/scroll/selection outside workspace mount lifetime. Show action receipts and source links at the point of approval. Copilot must use the same central case context and governed execution as voice/web/background work.

Simulation is an explicit surface/mode selected before adapters are constructed, with consistent labeling per capability. A missing or expired guest token should produce authentication/recovery, not automatically initialize a second local world. Demo fixtures must not be imported by production guest entry. Remove mock Markdown side effects from guest notifications and isolate staff demo reservation suggestions behind demo mode.

Suggested implementation order: G-003 exact-ID correctness → G-004/G-005 server stay/source projection → explicit simulation/auth boundary → recover handover/queue into S-001–S-004 → backend workspace/evidence/agent-run contracts and S-005–S-011 → authoritative request/media/history/notifications. Validate an actual voice/web/staff same-case flow, guest isolation, source drilldown, failed/denied action, reconnect and missing projection. Do not treat the PDF's latency projections or unimplemented testing-agent types as evidence that those gates pass.

### Reproducible inspection evidence

Commands run read-only (with request-scoped safe.directory to handle old checkout ownership; no global Git config changed):

```powershell
git rev-parse HEAD origin/integration origin/UI_for_users
git status --short
git -c safe.directory=D:/Arbio-Station/integration -C D:\Arbio-Station\integration show --stat wip/integration-uncommitted-2026-11-28
git -c safe.directory=D:/Arbio-Station/integration -C D:\Arbio-Station\integration diff b9fb4ad wip/integration-uncommitted-2026-11-28
git log --oneline b9fb4ad..origin/integration
git diff b9fb4ad origin/integration -- <each tracked WIP path>
git log --format='%h %s' b9fb4ad..origin/integration -- <each tracked WIP path>
git -c safe.directory=D:/Arbio-Station/integration -C D:\Arbio-Station\integration ls-tree -r --name-only wip/integration-uncommitted-2026-11-28 -- scripts/testing-agents apps/web/src/clients/api/requests.ts docs/Arbio-Station-GCP-Production-Architecture.pdf
git -c safe.directory=D:/Arbio-Station/integration -C D:\Arbio-Station\integration status --short --untracked-files=all -- apps/web/src/clients/api/requests.ts scripts/testing-agents docs/Arbio-Station-GCP-Production-Architecture.pdf
git show origin/UI_for_users:docs/ui-decisions.md
git show origin/UI_for_users:apps/guest/README.md
pdftotext D:\Arbio-Station\integration\docs\Arbio-Station-GCP-Production-Architecture.pdf -
```

Relevant later integration commits: `dc0811d` browser Node stubs; `a272335` API review fixes; `1e66648` voice turn handling; `bcf9851` concierge/Tavily and tool default; `1458470` voice title/dedupe; `0f6e1a7` merge; `c3401bf` lockfile. Of the tracked WIP paths, only bridge/tests, config and Vite change in this range. The 14 other paths are unchanged. Working-tree cleanliness output was empty. The only deliverable written is this report outside the source worktree.
