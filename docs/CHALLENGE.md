# How Arbio Station solves the challenge

Arbio Station connects fragmented hospitality information, guest conversations and operational work in one shared case. Its strongest idea is the connection: a voice request becomes evidence, a governed plan, owned work and a visible outcome without losing context at handover.

## The three Arbio layers

| Challenge layer | What Station provides | Evidence |
|---|---|---|
| Solve guest problems autonomously | Voice and chat intake, evidence retrieval, structured planning, policy checks and verified action results | [API](../apps/api/README.md), [Gemini](integrations/GEMINI.md) |
| Support humans when they take over | Case context, staff copilot, live guest/staff rooms and translation | [Voice](../apps/voice/README.md), [Vonage](integrations/VONAGE.md), [Gradium](integrations/GRADIUM.md) |
| Manage the work | Shared cases, subtickets, ownership, approval boundaries and persisted events | [Tickets](../packages/tickets/README.md), [ownership](architecture/ownership.md) |

These layers use a shared case model. A handover changes who acts; it preserves the guest's request and gathered evidence.

## A concrete demonstration

1. A guest reports that the heating is not working through the kiosk's voice interface.
2. The central API interprets the final guest turn and assembles relevant booking, property and operational evidence.
3. Gemini proposes a structured plan. Deterministic policy gates decide which actions can proceed and which require human approval.
4. The application records action outcomes and updates the same case the staff workspace displays.
5. A human can take over with the case context, a voice room and translation instead of asking the guest to start over.
6. The guest receives the centrally approved response, and the case records follow-up or resolution.

The operational adapters in the demo are simulated. This demonstrates orchestration and traceable state changes; it does not prove an actual maintenance vendor was dispatched. The modular physical kiosk and NFC checkout prototype add a tangible guest interaction surface: see [hardware](hardware/README.md).

## Judging criteria mapped to evidence

| Criterion from the supplied event brief | What to demonstrate |
|---|---|
| Technical complexity | A central planner, typed contracts, evidence retrieval, action policies, persisted cases, realtime audio, human handover and modular hardware connected through APIs. Show one request crossing these boundaries. |
| User experience | A guest speaks naturally, receives one response and can reach a person with context retained. Staff see the same case and work ownership. Show the physical checkout interaction where available. |
| Creativity | An agentic system connects fragmented hospitality systems to a voice concierge and a physical station, rather than treating each as a separate interface. |
| Would we use this on Monday? | Explain setup, credential requirements, policy boundaries, simulated adapters and incomplete endpoints. Show working flows and a credible path to real operational integrations. |

## Partner technologies

The main branch contains integrations for five partner technologies. Integration presence is separate from live verification or prize eligibility.

| Technology | Role | Evidence and boundary |
|---|---|---|
| Google Gemini | Central interpretation, planning, copilot and native realtime voice | [Integration](integrations/GEMINI.md); actual model IDs are documented, rather than inferred from challenge wording. |
| Gradium | Streaming transcription, human-call translation and an optional cascaded voice engine | [Integration](integrations/GRADIUM.md); cascaded mode requires an explicit flag. |
| Vonage | Video handover rooms, optional audio bridge and Verify v2 email 2FA | [Integration](integrations/VONAGE.md); 2FA and the audio connector are explicitly enabled. |
| Tavily | External search for grounded answers when local evidence is insufficient | [Search adapter](../apps/voice/packages/context/src/adapters/tavily.ts); needs a configured key. |
| Aikido | Security tooling integration and documented scanning workflow | [Runtime firewall](../apps/api/src/security/zen.ts) and [baseline scan report](orchestration/reports/Q1-aikido-baseline.md); no final scan score or vulnerability result is asserted here. |

## Evidence for partner challenges

- **Gemini:** show the actual configured model, a live central reasoning turn and the resulting case/action evidence. The supplied side-challenge brief names Gemini 4 Neon/Carbon/Hydrogen, Decision 1, Managed Agents or multimodal models. Main currently defaults to `gemini-3.8-flash` and `gemini-3.8-live`; confirm eligibility with organizers instead of claiming the named model requirement is satisfied.
- **Gradium:** show real transcription or translation, and explicitly identify whether the default Gemini Live engine or the feature-flagged Gradium ASR → Gemini Flash → Gradium TTS engine is running.
- **Vonage:** show the delivery and successful verification of a real Verify v2 email challenge when configured. A local TOTP login does not establish a Vonage verification.
- **Aikido:** capture the actual final scan screenshot with vulnerability counts and categories required by the brief. Do not substitute a fabricated clean score or an integration test result.

## Submission checklist

The supplied event text requests a public repository, a comprehensive README describing APIs/frameworks/tools, and a two-minute demo, with a deadline of **29 November 2026, 14:00 Europe/Berlin**. It also specifies at least four partner technologies, a maximum team size of five, and work created during the hackathon. The team must confirm those eligibility conditions and the actual submission status.

- [ ] Review repository visibility: the repository is currently **private**; the public-repository requirement still needs a team decision and change.
- [ ] Include the two-minute demo and working demo entry points.
- [ ] Record which providers were exercised live and which flows used simulations.
- [ ] Include real Aikido scan evidence if submitting that side challenge.
- [ ] Confirm model eligibility and any other partner-specific submission requirements.
- [ ] Check that committed media and documentation contain no credentials or private guest data.

## Current implementation boundaries

Central voice sessions suppress independent local supervisor replies and missed-VAD rescue so the API remains the response authority. Optional providers require credentials and flags. Operational adapters are simulated. Some `/v1` incident, audit-read, learning-suggestion and subticket-completion routes remain explicit `501` responses; legacy demo reset/advance controls use a separate legacy store. The physical station is a team prototype, not a claimed production hardware deployment.
