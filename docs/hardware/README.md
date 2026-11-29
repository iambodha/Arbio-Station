# The physical Arbio Station

**An apartment has a front door. Its support system should have a physical front door too.**

Arbio Station brings the same guest-support agent into the room: a small, modular station for voice, a visible
status screen and an NFC card interaction. A guest can ask for help where the problem happens, then continue on
their phone. At departure, an NFC tap gives checkout a physical interaction instead of another app form.

The team’s hardware prototype connects through the API. The agent, case history, policy and operational work stay
in the backend, so replacing a reader, enclosure or device does not mean rebuilding the support system.

![The physical Arbio Station prototype on the workbench](../media/hardware-station.jpg)

[Watch the team’s hardware demo](../media/hardware-demo.mp4) ·
[See the card interaction and confirmation](../media/hardware-checkout.jpg)

## Prototype and repository boundary

| Part | Evidence and current status |
|---|---|
| Physical station and API connection | Team-provided hardware prototype; demonstrated separately from the web applications. |
| NFC guest-checkout interaction | Part of the team’s prototype workflow. The reader is an input device; checkout remains a reservation-scoped business action. |
| Device design | The [original hardware brief](../brief.md#7-hardware-context-m5stack-cores3-ivans-device) specifies an M5Stack CoreS3 base and an external RFID2 NFC reader. |
| Shared software integration | `main` includes conversation, guest, voice and signed intake contracts, with durable processing and an audit trail. |
| Embedded firmware | Firmware, board wiring and a reproducible flashing package are not included in this checkout of `main`. The software repository documents the boundary the prototype connects to. |
| External operational systems | The included execution runtime uses simulation adapters. Real PMS or lock changes require the corresponding deployment adapter and credentials. |

## Modular by design

The station separates the physical interaction from the operational decision.

```mermaid
flowchart LR
    Guest[Guest] --> Voice[Microphone and speaker]
    Guest --> NFC[NFC card reader]
    Voice --> Gateway[Station device / trusted gateway]
    NFC --> Gateway
    Gateway --> API[Shared Arbio API]
    API --> Agent[Context + Gemini planner]
    Agent --> Policy[Policy and approval]
    Policy --> Jobs[Durable jobs and adapters]
    Jobs --> Status[Confirmed result and guest status]
    Status --> Gateway
    Status --> Phone[Guest phone]
    API --> Staff[Staff workspace]
```

| Module | Responsibility | Why it can be replaced |
|---|---|---|
| NFC reader | Detect the guest’s intentional card tap | A reader adapter supplies an interaction; the booking and permission model stays on the server. |
| Audio hardware | Capture speech and play the response | Audio connects to the voice-session boundary rather than implementing ticket logic on the device. |
| Screen and controls | Show progress, confirmation, mute state and a handoff to the phone | The guest-safe projection is supplied by the API. |
| Sensors | Report available readings, online state or tamper signals | The signed device-event contract carries identity, observation time and typed measurements. |
| Device gateway | Bind the device to the correct unit, authenticate requests and retry delivery | The backend accepts contracts, not a dependency on one board manufacturer. |
| Operational backend | Interpret, investigate, propose, authorize, execute and verify | Hardware, browser voice and typed chat converge on the same case services. |

The hardware brief specifies dual microphones, a speaker, touch display, Wi-Fi and USB-C on the CoreS3. NFC is an
external RFID2 module; temperature and humidity are optional ENV-IV add-ons. Optional peripherals should stay
optional in the client: an absent sensor means “not available,” never a fabricated measurement.

## NFC checkout: one tap, a complete workflow

The card tap is the beginning of checkout, not proof that every downstream operation has succeeded.

1. **Tap.** The station detects the card and provides immediate feedback.
2. **Resolve the stay.** The trusted gateway maps the interaction to the unit and the active reservation. A raw
   NFC UID alone is not a guest credential and must not grant access to unrelated bookings.
3. **Confirm intent.** The station presents the relevant departure action and confirms what the guest requested.
   No checkout is inferred from a stray read or an arbitrary card.
4. **Request the operational change.** The deployment’s checkout/PMS adapter performs the authorized operation.
   In the included simulation runtime, the result is explicitly a simulation.
5. **Record the confirmed event.** A gateway can report the result through the existing signed PMS intake contract,
   whose event kinds include `checked_out`. The source event ID is stable across retries.
6. **Show the outcome.** The station and guest app report confirmed status. A delayed provider response stays pending;
   it is never relabelled as a successful checkout.

The same NFC hardware can support backup-key return tracking, as described in the original brief. Checkout intent,
key return and a provider-confirmed reservation change are distinct facts; keeping them separate makes the station
useful to guests and trustworthy to operations.

## Existing integration contracts

These are routes implemented on `main`; paths and schemas are defined in
[`packages/contracts`](../../packages/contracts/src/api/operations.ts) and the generated
[OpenAPI document](../api/openapi.yaml).

| Interface | Purpose | Authentication / delivery |
|---|---|---|
| `POST /v1/conversations` | Open the reservation-scoped central conversation | Guest bearer or an authorized principal; idempotency key. |
| `POST /v1/conversations/:conversationId/turns` | Submit a final guest utterance or typed turn | Same authorized conversation; `Idempotency-Key: <turnId>:<revision>`. |
| `GET /v1/conversations/:conversationId/events` | Receive confirmed conversation updates | Authorized server-sent event stream with cursor replay. |
| `GET /v1/guest/stay` | Read the guest-safe stay view | Guest token scoped to one reservation. |
| `POST /v1/intake/device-events` | Submit telemetry, availability and device alerts | Signed service request with `intake:devices` scope. |
| `POST /v1/intake/pms-events` | Record PMS lifecycle observations, including `checked_out` | Signed service request with the operation’s required scope. |
| `POST /api/sessions` on the voice server | Start a guest-token-linked voice session | Guest token; central resolves the authoritative reservation and unit. |

There is no separate `/nfc/checkout` endpoint on `main`. The NFC-to-booking binding belongs to the prototype’s
trusted gateway; the existing PMS intake is an event-receipt boundary, not a universal command to modify any PMS.
Use a provider-confirmed checkout event after the appropriate operational adapter has completed its work.

### Signed device and lifecycle events

The intake client configuration is read from `ARBIO_INTAKE_CLIENTS`. Each client has a key ID, client ID, tenant,
secret and allowed scopes. Keep the service secret in the gateway/server credential store, rather than in a public
guest page or an NFC tag.

Requests use `X-Arbio-Key-Id`, `X-Arbio-Timestamp`, `X-Arbio-Signature` and `Idempotency-Key`. The signature covers
the method, original request path, timestamp and the SHA-256 of the exact request body. The implementation is
[`signIntake`](../../apps/api/src/intake/hmac.ts); replay detection and rate limits are shared through the database.
For intake mutations, the idempotency key must equal the payload’s source `eventId`.

Device events include `schemaVersion`, `eventId`, `deviceId`, `deviceKind`, `kind` and `observedAt`, plus optional
unit/property identity and measurements. Supported kinds are `battery_low`, `offline`, `online`, `tamper`, `reading`
and `alarm`. An NFC interaction is not misrepresented as a temperature reading or lock alarm.

## Why the hardware matters

- **Guest experience:** help is available in the apartment, without finding the booking message or installing an app.
- **Operational continuity:** a card interaction, spoken report and staff follow-up can reference the same stay and
  operational context instead of creating another disconnected inbox.
- **Practical deployment:** start with one device and the shared API; add a reader or sensor as a replaceable module.
- **A distinct interaction:** NFC makes a hospitality task tangible, while the agent system connects that interaction
  to the fragmented work behind it.

Hardware is an additional surface for the agentic system. It does not create a second ticket authority, bypass
approval policy or substitute a sensor reading for verified resolution.

## Related documentation

- [Project overview](../../README.md)
- [Challenge and judging criteria](../CHALLENGE.md)
- [Hardware design brief](../brief.md#7-hardware-context-m5stack-cores3-ivans-device)
- [Voice and Gradium integration](../integrations/GRADIUM.md)
- [API documentation](../../apps/api/README.md)
- [Device and PMS intake schemas](../../packages/contracts/src/api/bodies.ts)
