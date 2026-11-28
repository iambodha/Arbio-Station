# S6: Arbio's public technology stack

Researched 2026-11-28. Scope: Arbio Group GmbH (arbio.com), the Berlin-based, AI-native short-term-rental operator. The founders are Constantin Schröder (CEO) and Paul Bäumler. It raised a $36M Series A led by Eurazeo in October 2025.

Excluded as different companies: **ARB Interactive** (US social-casino company with a similar TS/Next/MySQL/AWS posting) and a "Software Developer UI (Java/JavaFX)" listing that turned up under the same search.

**Confidence labels**
- **a** = explicitly stated by Arbio (its own job posts, website, podcast, or marketplace listing)
- **b** = strongly implied by public evidence: a job requirement, or what Arbio's public production web apps expose (HTTP headers, DNS, shipped client-side JS bundles)
- **c** = guess or unverified (search-snippet only, or an inference)

**How the "b (bundle)" evidence was gathered:** we downloaded the public Next.js JavaScript served to any visitor of `app.arbio.com` and `portal.arbio.com`, and grepped it for vendor names and schema shapes. These bundles contain Zod schemas that look like a shared contracts package. That is strong evidence of what the code integrates with, but it is not a statement by Arbio. See "Pitch etiquette" below on how to phrase this.

---

## 1. Summary table

| Layer | Technology | Conf. | Source |
|---|---|---|---|
| Language | TypeScript (front and back) | a | Product Engineer job (current): https://arbio.careers.hibob.com/jobs/2ddea484-62f6-4678-9422-37ac4be87b2a (feed: https://careers.arbio.com/jobs.json) |
| Frontend | React; Next.js in production (`app.arbio.com`, `guest.arbio.com`, `portal.arbio.com`) | a (React) / b (Next.js) | Product Engineer job (above); `X-Powered-By: Next.js` on https://app.arbio.com and https://guest.arbio.com; Next.js named in the May 2025 Senior Fullstack post: https://www.hubmub.com/jobs/382083/senior-fullstack-developer-fmx |
| Backend | Node.js + Express | a | Product Engineer job: "React + Express Backend with Typescript, PostgreSQL and MongoDB, AWS Infra" |
| Databases | PostgreSQL and MongoDB (current); MySQL in 2025 postings | a | Product Engineer job; MySQL in https://www.hubmub.com/jobs/382083/senior-fullstack-developer-fmx (posted 2025-05-25) |
| Secondary DB/auth (Portal) | Supabase (Postgres + GoTrue auth, Google sign-in) for the Owner Portal; the bundle contains a "portal-migration" export schema with `sourceSystem: "supabase"`, which suggests a migration toward core services | b (bundle) | https://portal.arbio.com (JS bundle) |
| Cloud | AWS, Frankfurt region (eu-central-1) | a (AWS) / b (region) | Product Engineer job ("AWS Infra"); `app.arbio.com` served by `awselb/2.0` on 18.192.x/18.193.x (AWS eu-central-1 ranges); `media.arbio.com` = S3 + CloudFront |
| Edge/hosting extras | Vercel (fra1) for the Owner Portal; Cloudflare for some subdomains; Caddy in front of the marketing site | b | Response headers of https://portal.arbio.com, https://getportal.arbio.com, https://businessstays.arbio.com, https://arbio.com |
| Validation/contracts | Zod (very heavy use, `.strict()` schemas everywhere) | b (bundle) | https://app.arbio.com (JS bundle) |
| Frontend libs | Radix UI and Zustand (Portal); MUI, Redux, SWR traces (app) | b (bundle), weak | JS bundles |
| Web auth | NextAuth (guest app); Supabase Auth + Google OAuth (Portal); guest activation-code/OTP flows (`/api/guest-auth/*`, `/api/auth/otp`) | b (bundle) | JS bundles |
| Product analytics | PostHog (events, surveys, product tours, feature flags/early-access) | b (bundle) | JS bundles (`/api/surveys`, `/api/product_tours`, `/api/early_access_features`) |
| Tag manager | Google Tag Manager | b | HTML of https://arbio.com/en and https://portal.arbio.com |
| Error monitoring | Not identifiable (Sentry strings are only PostHog's Sentry bridge and a bot list) | c | n/a |
| Infra-as-code / K8s / queues / workflow engine | **Not publicly stated.** The CEO describes an in-house "workflow engine" that routes AI tickets. The bundle shows sync-run trigger enums (`bootstrap, webhook, scheduled_update, daily, manual, provider_mutation`) and `queued/running/succeeded/failed` job states, which suggests a job/queue system. No Temporal, Kafka, SQS or Terraform evidence | c | Podcast: https://www.buzzsprout.com/2539584/episodes/18914428 ; app bundle |
| CI/CD | Not public | c | n/a |
| Internal tooling | Linear (work tracking), Notion (docs); Claude Code and Codex for agentic engineering; Tailscale (DNS TXT); Google Workspace (MX); Mailjet (SPF) | a (Linear, Notion, Claude Code/Codex) / b (DNS) | Product Engineer job; DNS TXT/MX of arbio.com |
| Team size | "lean 5-people engineering team" | a | Product Engineer job |
| **AI: LLM providers** | Staff get "Opus 4.6, GPT 5.4, Gemini 3.1 Pro" as an unlimited token budget. In the product, the owner-chat schema has `provider: enum["google","openai"]` plus `modelId` and `fallback` fields, so **Gemini and OpenAI with fallback in production**. An `anthropic-domain-verification` TXT record exists on arbio.com (an Anthropic org/Claude for Work account) | a (staff tools) / b (product: Google+OpenAI) / b (Anthropic account) | Benefits in https://careers.arbio.com/jobs.json ; app bundle ; DNS TXT |
| AI: product surfaces | AI guest-comms agent over their own knowledge base; conversation analysis (sentiment, issues, summary); AI ticketing tool plus workflow engine; owner "revenue agent" / "Ask Arbio" chat; voice AI in development "with big AI labs" | a | Podcast (above); Hostaway Marketplace listing: https://www.hostaway.com/marketplace/arbio/ |
| AI: agent architecture | Agent runtime, memory, tool integration, security, observability, evaluation; "agents that handle reservations, sync platforms, resolve conflicts" | a (concepts only, no frameworks named) | https://arbio.com/en/magazine/why-we-replaced-ai-engineer-with-agent-engineer |
| AI: voice | **ElevenLabs + Twilio** (`elevenlabs_twilio`), plain **Twilio**, **Aircall**, and a `web_tester` channel. Voice-agent tools: `find_reservation, get_access_info, get_payment_info, answer_question, request_booking_change, log_followup_request, send_sms, request_verification, submit_verification`. Caller states: `unknown_caller`, `phone_matched_single_reservation`, `verified_guest`, `handoff_required` | b (bundle) | https://app.arbio.com (JS bundle) |
| AI: vector DB | Unverified search snippet mentioning "MongoDB Atlas, Pinecone" for an Arbio AI/Agent Engineer post (pages now 410 Gone) | c | search snippet only; postings expired |
| Agent frameworks | None named publicly | c | n/a |
| **PMS / channel manager** | **Multi-PMS by design.** Provider enums: `hostaway, voffice, smoobu, apaleo, mews, guesty`. Auth kinds: `api_key, oauth, marketplace` ("Marketplace PMA connections are supported only for Hostaway"). Apaleo via OAuth; Mews via Marketplace access token; Smoobu via API key + secret; Hostaway via account ID + API key. Revenue-team job: "We operate across multiple PMS platforms simultaneously" | a (multi-PMS, Hostaway Marketplace app) / b (vendor list) | Revenue Manager job in https://careers.arbio.com/jobs.json ; https://www.hostaway.com/marketplace/arbio/ ; JS bundles |
| PMS sync purposes | `property_sync, property_action, reservation_sync, reservation_action, guest_messaging_sync, guest_messaging_action, connection_validation`; connection status `pending, active, invalid, revoked, failed, reconnect_required` | b (bundle) | app bundle |
| OTAs | Airbnb and Booking.com (plus "all common platforms"); Google demand signals for pricing | a | https://arbio.com/en/arbio-for-guests ; https://tech.eu/2025/10/14/arbio-raises-36m-series-a-to-redefine-property-management/ ; podcast |
| Pricing/RMS | In-house dynamic pricing ("We build our own pricing software"; Revenue-as-a-Service for external clients) | a | Revenue Manager job; tech.eu |
| Smart locks / access | **Nuki** first-class; other types `non_nuki_keypad, ring_to_open, call_to_open, chip, physical_key`, with primary/backup access methods. Website: self check-in with digital keys | a (self check-in) / b (Nuki) | https://arbio.com/en/arbio-for-guests ; app bundle |
| Guest registration / check-in | **Chekin** (guest registration; reminders via `hostaway` conversation or `sms` channel) | b (bundle) | app bundle; Chekin terms links in bundle |
| Guest messaging channels | PMS/OTA inbox via Hostaway conversations; SMS; phone. Contact types include `email, phone, slack, whatsapp, website`. WhatsApp is used informally with owners | b | app and Portal bundles |
| Payments | **Stripe** (PaymentIntents, publishable key in the guest booking flow) | a (podcast) / b (bundle) | Podcast; app bundle |
| Accounting | **DATEV** (bookkeeping/closes, HGB), **LucaNet** (consolidation, a plus), Moss (AI accounting, mentioned as an example) | a | (Sr.) Accountant job in https://careers.arbio.com/jobs.json |
| CRM / GTM | **HubSpot**, **Clay** | a | Account Executive / BDR jobs in https://careers.arbio.com/jobs.json |
| HR / ATS | HiBob (current); Recruitee (2025, now unhosted) | b | job URLs `arbio.careers.hibob.com`; old `arbio.recruitee.com` links |
| Forms | Typeform (invoice request) | a | https://arbio.com/en/arbio-for-guests |
| Field ops / cleaning | In-house "service provider app" ("custom app" for service providers); Ops jobs require "PMS and ticketing tools". No Breezeway, Properly or Turno found | a (own app) / c (no 3rd-party) | Podcast; Property Operations Lead job |
| Help desk | In-house AI ticketing tool; no Zendesk/Intercom/Front evidence | a / c | Podcast |
| Public API / dev portal | **None published.** Only partner-facing app listings (Hostaway Marketplace, Mews Marketplace integration) | a (absence) | Search; https://www.hostaway.com/marketplace/arbio/ |
| GitHub / StackShare | No public GitHub org or StackShare profile found | c | Search |

---

## 2. Details

### 2.1 Engineering stack (stated)
The current Product Engineer posting (Berlin, Nov 2026 feed) says:
> "Tech Stack: React + Express Backend with Typescript, PostgreSQL and MongoDB, AWS Infra. Linear to track work and Notion for documentation."

The same posting describes the mission as "agentic AI systems that observe, decide, and act on real-world property operations, with humans in the loop". It also expects candidates to "live in the agentic engineering way of working (Claude Code, Codex…)".

Earlier postings from May 2025 (Recruitee, mirrored on hubmub) listed TypeScript, Next.js/React, Node.js, **MySQL**, AWS, and "integrating with diverse providers". Read together, the two suggest **Postgres has replaced or joined MySQL**, with MongoDB alongside, plausibly for documents, conversations and vectors (unconfirmed).

### 2.2 What production exposes (b)
- **Hosting:** `app.arbio.com` sits behind an AWS ALB in eu-central-1. `media.arbio.com` is S3 + CloudFront. `portal.arbio.com` runs on Vercel fra1. `getportal.arbio.com` and `businessstays.arbio.com` sit behind Cloudflare.
- **Service taxonomy:** a data-export schema lists target services `oms, pms, rms, dfs, oas, nms, portal`. These are likely Operations, Property, Revenue, Distribution/Data, Owner-app and Notification services (our reading, c). It also lists tables such as `pms_connections, properties, channels, reservations, reservation_price_elements, reservation_versions, daily_property_facts, daily_channel_facts, sync_runs, property_groups, cost_entries, profitability_settings, chat_sessions, chat_messages, staff_audit_log`. That points to a **service-oriented backend with a PMS-abstraction layer and versioned reservations**.
- **API conventions seen in schemas:**
  - camelCase JSON fields
  - UUID ids for orgs and connections
  - **prefixed resource IDs** in some domains, e.g. `cnt-…` (country), `cty-…` (city), `prp-…`, `bld-…`
  - `{ data, meta: { count } }` list envelopes
  - `idempotency-key` header and `idempotencyKey` body field on bulk upserts
  - cursor pagination (`cursor`/`nextCursor`)
  - optimistic concurrency via a `version` integer
  - `contractVersion: 1` on contracts
  - timestamps are mixed: epoch-ms integers (`createdAt`, `updatedAt`) and ISO-8601 with offset (`startedAt`, `exportedAt`)
  - REST paths like `/api/guest-auth/...`, `/api/admin/orgs`, `/api/data/dashboard`
  - **no GraphQL or tRPC seen**
- **Event shape:** `{ eventId: uuid, resource: "pma_connection", resourceId: uuid, action: "connect"|"disconnect", timestamp: int, data }`. This is a resource/action event envelope, not dotted `reservation.created` names.

### 2.3 AI
- **Stated:** LLMs automate guest/owner/provider comms (tech.eu). The guest agent runs on Arbio's own knowledge base, with conversation analysis and an AI ticket router plus workflow engine. The owner "revenue agent" is trained on about 3 years of internal data. Voice is being built "with big AI labs and models" (podcast, 2026-03-31).
- **Product providers (b):** the Portal chat response schema has `provider: "google" | "openai"`, a `modelId`, and a `fallback` boolean. So production chat uses **Gemini and OpenAI with failover**. Anthropic is used internally (Claude Code, the Opus perk, and an Anthropic domain verification), but no Anthropic product integration was seen.
- **Voice (b):** ElevenLabs Conversational AI over Twilio, plus Twilio and Aircall paths, with a tool-calling contract (listed in the table above), phone-number-to-reservation matching, and identity verification before access codes or payment info are shared.

### 2.4 Business systems
Several PMSs (Hostaway, vOffice, Smoobu, apaleo, Mews; Guesty in the import list). Airbnb and Booking.com. Nuki plus keypads. Chekin. Stripe. DATEV and LucaNet. HubSpot and Clay. HiBob. Typeform. Google Workspace. Mailjet. Linear and Notion.

The owner-facing **Arbio Portal** is a free P&L plus "Ask Arbio" AI. It is listed on the Hostaway Marketplace and connects to Smoobu, Hostaway, Mews and apaleo, which makes it a lead-gen funnel for PMS-using agencies.

### 2.5 Public API
Arbio publishes no developer portal, API docs or webhook spec. Its conventions can only be inferred from the shipped schemas (2.2).

---

## 3. Recommendations for our build (TS/Node + Postgres monorepo)

1. **Cloud:** target **AWS eu-central-1 (Frankfurt)**. Use ECS/Fargate or App Runner behind an ALB, S3 + CloudFront for media, and RDS Postgres. Avoid GCP/Azure-specific services. A Vercel-hosted Next.js frontend is acceptable, since Arbio does this for the Portal.
2. **Language/framework:** keep TypeScript end to end. Use **Express** (or a thin layer that stays Express-compatible) for the API and **Next.js/React** for the web apps. If we picked Fastify or Nest, keep it swappable or mention it explicitly.
3. **Database:** **Postgres is the right core.** Add pgvector for RAG, and note that MongoDB is in their stack: keep a repository/port interface so a Mongo adapter is credible. Don't add MySQL.
4. **Validation/contracts:** use **Zod** as the single source of truth in a shared `contracts` package with `.strict()` schemas. This mirrors their approach exactly.
5. **API style:** REST + JSON with these conventions:
   - camelCase fields
   - UUIDs (consider type-prefixed IDs like `prp-…` for public resources)
   - `{ data, meta }` envelopes
   - cursor pagination
   - an `Idempotency-Key` header on writes
   - an integer `version` for optimistic locking
   - ISO-8601 timestamps with offset

   No GraphQL. For webhooks/events, use a `{ eventId, resource, resourceId, action, timestamp, data }` envelope.
6. **PMS layer:** build a **PMS adapter interface with Hostaway first**, then apaleo, Mews and Smoobu stubs. Model connections as `provider + connectionKind (api_key|oauth|marketplace) + allowedPurposes[] + status`, with the exact purpose and status vocab from 2.2. Show "works alongside your multi-PMS setup", not "replace your PMS".
7. **Queue/workflows:** nothing is stated. Use something AWS-native and boring: **SQS + a Postgres job table**, or pg-boss/BullMQ (Redis via ElastiCache). Model sync runs with `trigger` and `status` enums. Don't sell Temporal as "matching their stack".
8. **LLM provider:** build a **provider-agnostic LLM gateway with fallback**. Default to **Gemini + OpenAI**, which matches their production schema, and offer Anthropic as an option. Keep `provider`, `modelId` and `fallback` in responses.
9. **Voice:** target **ElevenLabs Conversational AI + Twilio** (Aircall as a second telephony adapter). Reuse their tool names and the verify-before-disclosing-access-codes pattern.
10. **Access and check-in:** use a **Nuki** adapter plus generic keypad/ring-to-open access types with primary/backup methods, and a **Chekin** registration-status hook.
11. **Payments:** Stripe (PaymentIntents) only.
12. **Analytics:** PostHog (EU) for product analytics and flags.
13. **Accounting exports:** a DATEV-compatible export (CSV/EXTF) is a strong German-market signal.
14. **Ops tooling in the pitch:** link to Linear and Notion where relevant. A Slack/WhatsApp notifier is fine.

**Pitch etiquette:** say "aligned with the stack you describe publicly (TypeScript/React/Express/Postgres/AWS) and the integrations your products show (Hostaway, apaleo, Mews, Smoobu, Nuki, Chekin, Stripe, ElevenLabs/Twilio)". Do not quote internal table names, service codes or bundle internals at them. It can read as intrusive even though the code is publicly served.

---

## 4. Open questions
- Which queue and workflow tech runs their "workflow engine" (SQS? BullMQ? Temporal? something in-house)? And are there IaC/CI tools (Terraform/CDK, GitHub Actions)?
- What is MongoDB's role versus Postgres (conversations, knowledge base, vectors)? Is a vector store in use (Atlas Vector Search? Pinecone, which is unverified)?
- Which PMS runs Arbio's own portfolio: Hostaway (most evidence), vOffice (used for availability checks in the guest app), or a mix after acquisitions?
- What are the service codes `oms/pms/rms/dfs/oas/nms`, and is there an internal event bus between them?
- Which LLMs drive guest messaging and voice in production (Gemini vs OpenAI vs Claude), and which ElevenLabs agent setup?
- Do they want partner/public APIs at all? Today there is none.
- Is the Supabase-backed Portal being migrated into the core AWS services? The export schema suggests yes.
